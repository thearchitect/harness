/*
 * Harness.app's privacy permissions, as macOS keeps them for the app that answers for this process
 * (harness.m starts it disclaimed: it answers for itself, inside Harness.app). Which permissions
 * there are, and how each is asked for, is packages/protocol/src/permissions.ts's to decide (the
 * hub asks); this program tells their states and does what it is told:
 *
 *   check                          first { system: { macos, trusted, trustedEveryApp } }: the running
 *                                  macOS's version and Accessibility's two answers, which the hub
 *                                  reads by that version (hub/macos-permissions.ts
 *                                  decidePermissions); then a line of JSON per permission:
 *                                  { service, target?, name?, state, reason? }, asking nothing
 *   request <service> [target]     macOS's question, answered when its dialog closed
 *   settings <service> [target]    its System Settings pane opened
 *   responsible                    { pid, responsible }: whom macOS asks for this process
 *
 * What the system calls do not tell, the TCC databases do, read-only: the system's
 * (/Library/Application Support/com.apple.TCC) and the user's (~/Library/Application Support/
 * com.apple.TCC), each readable only with full disk access. macOS 27 moved the user's out of any
 * app's reach: a database not there, or not opening, tells nothing (unknown), never "not asked".
 */
#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Contacts/Contacts.h>
#import <CoreBluetooth/CoreBluetooth.h>
#import <CoreGraphics/CoreGraphics.h>
#import <EventKit/EventKit.h>
#import <IOKit/hidsystem/IOHIDLib.h>
#import <Network/Network.h>
#import <Photos/Photos.h>
#include <dlfcn.h>
#include <dns_sd.h>
#include <errno.h>
#include <fcntl.h>
#include <pwd.h>
#include <sqlite3.h>
#include <unistd.h>

#include "permissions.h"

/* The identifier macOS keeps this app's grants by: its own bundle's — the placed copy's real one,
   the store copy's `….unplaced`, a test's copy's test identifier — never another copy's. */
static NSString *ownIdentifier(void) {
  return NSBundle.mainBundle.bundleIdentifier;
}
static NSString *const SYSTEM_DATABASE = @"/Library/Application Support/com.apple.TCC/TCC.db";
static NSString *const NEEDS_FULL_DISK_ACCESS = @"needs full disk access";
static NSString *const RESTRICTED = @"restricted by a configuration profile";
static NSString *const DATABASE_MISSING = @"its TCC database is not there";
static NSString *const DATABASE_UNREADABLE = @"its TCC database does not open";
static const int64_t ANSWER_WAIT = 300; /* seconds a dialog may wait for its answer */

/* Each permission: its name for harness, its TCC service, its System Settings pane (none: local network) */
typedef struct {
  const char *name;
  const char *tcc;
  const char *pane;
} Service;

static const Service SERVICES[] = {
    {"FullDiskAccess", "kTCCServiceSystemPolicyAllFiles", "Privacy_AllFiles"},
    {"AppManagement", "kTCCServiceSystemPolicyAppBundles", "Privacy_AppBundles"},
    {"Accessibility", "kTCCServiceAccessibility", "Privacy_Accessibility"},
    {"PostEvent", "kTCCServicePostEvent", "Privacy_Accessibility"}, /* "Events" in the Accessibility pane */
    {"ScreenCapture", "kTCCServiceScreenCapture", "Privacy_ScreenCapture"},
    {"ListenEvent", "kTCCServiceListenEvent", "Privacy_ListenEvent"},
    {"DeveloperTool", "kTCCServiceDeveloperTool", "Privacy_DevTools"},
    {"Camera", "kTCCServiceCamera", "Privacy_Camera"},
    {"Microphone", "kTCCServiceMicrophone", "Privacy_Microphone"},
    {"Contacts", "kTCCServiceAddressBook", "Privacy_Contacts"},
    {"Calendars", "kTCCServiceCalendar", "Privacy_Calendars"},
    {"Reminders", "kTCCServiceReminders", "Privacy_Reminders"},
    {"Photos", "kTCCServicePhotos", "Privacy_Photos"},
    {"Bluetooth", "kTCCServiceBluetoothAlways", "Privacy_Bluetooth"},
    {"LocalNetwork", NULL, NULL}, /* no pane of its own: only macOS's question */
    {"Automation", "kTCCServiceAppleEvents", "Privacy_Automation"},
};

/* The apps agents control out of the box (permissions.ts MAIN_AUTOMATION_TARGETS) */
static NSArray<NSArray<NSString *> *> *mainTargets(void) {
  return @[ @[ @"com.apple.systemevents", @"System Events" ], @[ @"com.apple.finder", @"Finder" ] ];
}

static const Service *serviceNamed(const char *name) {
  for (size_t index = 0; index < sizeof SERVICES / sizeof SERVICES[0]; index++) {
    if (strcmp(SERVICES[index].name, name) == 0) {
      return &SERVICES[index];
    } else {
      /* another one */
    }
  }
  return NULL;
}

static void waitFor(dispatch_semaphore_t done) {
  dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, ANSWER_WAIT * (int64_t)NSEC_PER_SEC));
}

/* ---- what a permission is: a state and why */

static NSDictionary *answer(NSString *state, NSString *reason) {
  return reason != nil ? @{@"state" : state, @"reason" : reason} : @{@"state" : state};
}

static NSDictionary *unknownAnswer(long value) {
  return answer(@"unknown", [NSString stringWithFormat:@"unknown answer %ld", value]);
}

static void line(NSString *service, NSDictionary *state, NSDictionary *more) {
  NSMutableDictionary *record = [NSMutableDictionary dictionaryWithDictionary:@{@"service" : service}];
  [record addEntriesFromDictionary:more ?: @{}];
  [record addEntriesFromDictionary:state];
  NSData *json = [NSJSONSerialization dataWithJSONObject:record options:NSJSONWritingWithoutEscapingSlashes error:nil];
  fwrite(json.bytes, 1, json.length, stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

/* ---- the TCC databases, read-only */

typedef enum { ROWS_SOME, ROWS_NONE, ROWS_MISSING, ROWS_UNREADABLE } Rows;

static NSString *userDatabase(void) {
  struct passwd *user = getpwuid(getuid());
  NSString *home = user != NULL ? @(user->pw_dir) : NSHomeDirectory();
  return [home stringByAppendingPathComponent:@"Library/Application Support/com.apple.TCC/TCC.db"];
}

/* Full disk access: the system's database opens for reading */
static BOOL fullDiskAccess(void) {
  int file = open(SYSTEM_DATABASE.fileSystemRepresentation, O_RDONLY);
  if (file < 0) {
    return NO;
  } else {
    close(file);
    return YES;
  }
}

/* `sql`'s rows, its parameters `values` (?1, ?2…), each given to `each`; a database not there is missing */
static Rows tccRows(NSString *database, const char *sql, NSArray<NSString *> *values, void (^each)(sqlite3_stmt *row)) {
  if (access(database.fileSystemRepresentation, F_OK) != 0 && errno == ENOENT) {
    return ROWS_MISSING; /* never created, or out of reach (macOS 27 moved the user's) */
  } else {
    NSString *uri = [NSString stringWithFormat:@"%@?mode=ro&immutable=1", [NSURL fileURLWithPath:database].absoluteString];
    sqlite3 *connection = NULL;
    sqlite3_stmt *statement = NULL;
    Rows rows = ROWS_UNREADABLE;
    if (sqlite3_open_v2(uri.UTF8String, &connection, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, NULL) != SQLITE_OK) {
      /* not readable here */
    } else if (sqlite3_prepare_v2(connection, sql, -1, &statement, NULL) != SQLITE_OK) {
      /* not readable here: its columns are not these */
    } else {
      for (NSUInteger index = 0; index < values.count; index++) {
        sqlite3_bind_text(statement, (int)index + 1, values[index].UTF8String, -1, SQLITE_TRANSIENT);
      }
      rows = ROWS_NONE;
      int step = sqlite3_step(statement);
      while (step == SQLITE_ROW) {
        rows = ROWS_SOME;
        each(statement);
        step = sqlite3_step(statement);
      }
      if (step != SQLITE_DONE) {
        rows = ROWS_UNREADABLE;
      } else {
        /* every row read */
      }
    }
    sqlite3_finalize(statement);
    sqlite3_close(connection);
    return rows;
  }
}

/* auth_value: 0 denied, 2 allowed, 3 limited; another (1: unknown) is no grant */
static NSDictionary *stateOfAuth(int auth) {
  switch (auth) {
    case 2:
    case 3:
      return answer(@"granted", nil);
    case 0:
      return answer(@"denied", nil);
    default:
      return answer(@"not-granted", nil);
  }
}

/* What rows read tell: the last row's state, `not-asked` with none; a database not there or not opening, nothing */
static NSDictionary *rowsAnswer(Rows rows, int auth) {
  switch (rows) {
    case ROWS_SOME:
      return stateOfAuth(auth);
    case ROWS_NONE:
      return answer(@"not-asked", nil);
    case ROWS_MISSING:
      return answer(@"unknown", DATABASE_MISSING);
    case ROWS_UNREADABLE:
      return answer(@"unknown", DATABASE_UNREADABLE);
    default:
      abort(); /* unreachable: every Rows is above */
  }
}

/* harness's row for `service` in `database`: its state, `not-asked` without one */
static NSDictionary *rowState(NSString *database, const char *service) {
  __block int auth = -1;
  Rows rows = tccRows(database, "SELECT auth_value FROM access WHERE service = ?1 AND client = ?2 AND client_type = 0", @[ @(service), ownIdentifier() ],
                      ^(sqlite3_stmt *row) {
                        auth = sqlite3_column_int(row, 0);
                      });
  return rowsAnswer(rows, auth);
}

/* ---- System Settings' switches */

/* Granted only in System Settings: its row, readable with full disk access */
static NSDictionary *settingsOnly(NSString *database, const char *service, BOOL readable) {
  return readable ? rowState(database, service) : answer(@"unknown", NEEDS_FULL_DISK_ACCESS);
}

/* A switch macOS tells as granted or not: its row tells a refusal from no answer, when readable */
static NSDictionary *switchState(const char *service, BOOL granted, BOOL readable) {
  if (granted) {
    return answer(@"granted", nil);
  } else if (!readable) {
    return answer(@"not-granted", nil);
  } else {
    NSDictionary *row = rowState(SYSTEM_DATABASE, service);
    return [row[@"state"] isEqualToString:@"granted"] ? answer(@"not-granted", nil) : row; /* the row behind the call: not granted yet */
  }
}

static NSDictionary *listenEvent(void) {
  IOHIDAccessType access = IOHIDCheckAccess(kIOHIDRequestTypeListenEvent);
  switch (access) {
    case kIOHIDAccessTypeGranted:
      return answer(@"granted", nil);
    case kIOHIDAccessTypeDenied:
      return answer(@"denied", nil);
    case kIOHIDAccessTypeUnknown:
      return answer(@"not-asked", nil);
    default:
      return unknownAnswer((long)access);
  }
}

/* ---- the dialogs' permissions, by their frameworks */

static NSDictionary *capture(AVMediaType type) {
  AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:type];
  switch (status) {
    case AVAuthorizationStatusAuthorized:
      return answer(@"granted", nil);
    case AVAuthorizationStatusDenied:
      return answer(@"denied", nil);
    case AVAuthorizationStatusRestricted:
      return answer(@"denied", RESTRICTED);
    case AVAuthorizationStatusNotDetermined:
      return answer(@"not-asked", nil);
    default:
      return unknownAnswer((long)status);
  }
}

static NSDictionary *contacts(void) {
  CNAuthorizationStatus status = [CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts];
  switch (status) {
    case CNAuthorizationStatusAuthorized:
      return answer(@"granted", nil);
    case CNAuthorizationStatusDenied:
      return answer(@"denied", nil);
    case CNAuthorizationStatusRestricted:
      return answer(@"denied", RESTRICTED);
    case CNAuthorizationStatusNotDetermined:
      return answer(@"not-asked", nil);
    default:
      return unknownAnswer((long)status); /* CNAuthorizationStatusLimited among them: iOS's alone, not in the macOS SDK */
  }
}

static NSDictionary *events(EKEntityType type) {
  EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:type];
  switch (status) {
    case EKAuthorizationStatusFullAccess:
      return answer(@"granted", nil);
    case EKAuthorizationStatusWriteOnly:
      return answer(@"not-granted", @"write only");
    case EKAuthorizationStatusDenied:
      return answer(@"denied", nil);
    case EKAuthorizationStatusRestricted:
      return answer(@"denied", RESTRICTED);
    case EKAuthorizationStatusNotDetermined:
      return answer(@"not-asked", nil);
    default:
      return unknownAnswer((long)status);
  }
}

static NSDictionary *photos(void) {
  PHAuthorizationStatus status = [PHPhotoLibrary authorizationStatusForAccessLevel:PHAccessLevelReadWrite];
  switch (status) {
    case PHAuthorizationStatusAuthorized:
      return answer(@"granted", nil);
    case PHAuthorizationStatusLimited:
      return answer(@"granted", @"limited to the photos chosen");
    case PHAuthorizationStatusDenied:
      return answer(@"denied", nil);
    case PHAuthorizationStatusRestricted:
      return answer(@"denied", RESTRICTED);
    case PHAuthorizationStatusNotDetermined:
      return answer(@"not-asked", nil);
    default:
      return unknownAnswer((long)status);
  }
}

static NSDictionary *bluetooth(void) {
  CBManagerAuthorization status = CBManager.authorization;
  switch (status) {
    case CBManagerAuthorizationAllowedAlways:
      return answer(@"granted", nil);
    case CBManagerAuthorizationDenied:
      return answer(@"denied", nil);
    case CBManagerAuthorizationRestricted:
      return answer(@"denied", RESTRICTED);
    case CBManagerAuthorizationNotDetermined:
      return answer(@"not-asked", nil);
    default:
      return unknownAnswer((long)status);
  }
}

/* ---- Automation, per app */

static NSString *appName(NSString *bundleId) {
  NSURL *url = [[NSWorkspace sharedWorkspace] URLForApplicationWithBundleIdentifier:bundleId];
  NSBundle *bundle = url != nil ? [NSBundle bundleWithURL:url] : nil;
  NSString *name = [bundle objectForInfoDictionaryKey:@"CFBundleDisplayName"] ?: [bundle objectForInfoDictionaryKey:@"CFBundleName"];
  if (bundle == nil) {
    return bundleId; /* no app: its id */
  } else if (name != nil) {
    return name;
  } else {
    return url.lastPathComponent.stringByDeletingPathExtension;
  }
}

/* Harness's Automation rows in the user's database: each target's state */
static Rows automationRows(NSString *target, void (^each)(NSString *target, int auth)) {
  const char *all = "SELECT indirect_object_identifier, auth_value FROM access WHERE service = 'kTCCServiceAppleEvents' AND client = ?1 AND client_type = 0";
  const char *one = "SELECT indirect_object_identifier, auth_value FROM access WHERE service = 'kTCCServiceAppleEvents' AND client = ?1 AND client_type = 0 "
                    "AND indirect_object_identifier = ?2";
  return tccRows(userDatabase(), target == nil ? all : one, target == nil ? @[ ownIdentifier() ] : @[ ownIdentifier(), target ], ^(sqlite3_stmt *row) {
    const unsigned char *identifier = sqlite3_column_text(row, 0);
    each(identifier != NULL ? @((const char *)identifier) : @"", sqlite3_column_int(row, 1));
  });
}

static OSStatus automate(NSString *bundleId, Boolean ask) {
  AEAddressDesc target;
  const char *identifier = bundleId.UTF8String;
  if (AECreateDesc(typeApplicationBundleID, identifier, strlen(identifier), &target) != noErr) {
    return paramErr;
  } else {
    OSStatus answered = AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, ask);
    AEDisposeDesc(&target);
    return answered;
  }
}

/* A main target: macOS's answer while it runs; else its row, readable with full disk access */
static NSDictionary *automation(NSString *bundleId, BOOL readable) {
  OSStatus answered = automate(bundleId, false);
  switch (answered) {
    case noErr:
      return answer(@"granted", nil);
    case errAEEventNotPermitted:
      return answer(@"denied", nil);
    case errAEEventWouldRequireUserConsent:
      return answer(@"not-asked", nil);
    case procNotFound: {
      if (!readable) {
        return answer(@"unknown", @"not running");
      } else {
        __block int auth = -1;
        Rows rows = automationRows(bundleId, ^(NSString *target __unused, int value) {
          auth = value;
        });
        return rowsAnswer(rows, auth);
      }
    }
    default:
      return unknownAnswer((long)answered);
  }
}

/* ---- check */

/* Trusted for every app, not the chosen ones alone (macOS 27.3); earlier, AXIsProcessTrusted's answer. The prompt's
 * option is given: without it the call crashes when not trusted (macOS 27.2) */
static BOOL trustedForEveryApp(void) {
  NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt : @NO, @"AXTrustedCheckOptionTargetBundleIdentifier" : @"*"};
  return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
}

/* The running macOS's version and Accessibility's two answers: every app's control, or the apps chosen (macOS 27.3) */
static void systemLine(void) {
  NSOperatingSystemVersion version = NSProcessInfo.processInfo.operatingSystemVersion;
  BOOL trusted = AXIsProcessTrusted();
  BOOL everyApp = trusted && trustedForEveryApp();
  NSString *macos = [NSString stringWithFormat:@"%ld.%ld.%ld", (long)version.majorVersion, (long)version.minorVersion, (long)version.patchVersion];
  NSDictionary *record = @{@"system" : @{@"macos" : macos, @"trusted" : @(trusted), @"trustedEveryApp" : @(everyApp)}};
  NSData *json = [NSJSONSerialization dataWithJSONObject:record options:NSJSONWritingWithoutEscapingSlashes error:nil];
  fwrite(json.bytes, 1, json.length, stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

static int check(void) {
  BOOL readable = fullDiskAccess();
  systemLine();
  line(@"FullDiskAccess", answer(readable ? @"granted" : @"not-granted", nil), nil);
  line(@"AppManagement", settingsOnly(userDatabase(), "kTCCServiceSystemPolicyAppBundles", readable), nil);
  line(@"Accessibility", switchState("kTCCServiceAccessibility", AXIsProcessTrusted(), readable), nil);
  line(@"PostEvent", switchState("kTCCServicePostEvent", CGPreflightPostEventAccess(), readable), nil);
  line(@"ScreenCapture", switchState("kTCCServiceScreenCapture", CGPreflightScreenCaptureAccess(), readable), nil);
  line(@"ListenEvent", listenEvent(), nil);
  line(@"DeveloperTool", settingsOnly(SYSTEM_DATABASE, "kTCCServiceDeveloperTool", readable), nil);
  line(@"Camera", capture(AVMediaTypeVideo), nil);
  line(@"Microphone", capture(AVMediaTypeAudio), nil);
  line(@"Contacts", contacts(), nil);
  line(@"Calendars", events(EKEntityTypeEvent), nil);
  line(@"Reminders", events(EKEntityTypeReminder), nil);
  line(@"Photos", photos(), nil);
  line(@"Bluetooth", bluetooth(), nil);
  line(@"LocalNetwork", answer(@"unknown", @"macOS tells it only when asked"), nil);
  NSMutableSet<NSString *> *main = [NSMutableSet set];
  for (NSArray<NSString *> *target in mainTargets()) {
    [main addObject:target[0]];
    line(@"Automation", automation(target[0], readable), @{@"target" : target[0], @"name" : target[1]});
  }
  if (!readable) {
    line(@"Automation", answer(@"unknown", NEEDS_FULL_DISK_ACCESS), nil); /* the apps asked during work: other apps, together */
  } else {
    Rows rows = automationRows(nil, ^(NSString *target, int auth) {
      if ([main containsObject:target] || target.length == 0) {
        /* shown already, or no app */
      } else {
        line(@"Automation", stateOfAuth(auth), @{@"target" : target, @"name" : appName(target)});
      }
    });
    if (rows == ROWS_UNREADABLE || rows == ROWS_MISSING) {
      line(@"Automation", rowsAnswer(rows, -1), nil);
    } else {
      /* every app asked is shown, or none was */
    }
  }
  return 0;
}

/* ---- request: macOS's question */

@interface BluetoothAnswer : NSObject <CBCentralManagerDelegate>
@property(nonatomic, strong) dispatch_semaphore_t done;
@end

@implementation BluetoothAnswer
- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
  if (CBManager.authorization != CBManagerAuthorizationNotDetermined) {
    dispatch_semaphore_signal(self.done);
  } else {
    /* the dialog is still open */
  }
}
@end

/* Browsing for a service asks; it then finds one, or fails with the policy's refusal */
static void askLocalNetwork(void) {
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  nw_browse_descriptor_t descriptor = nw_browse_descriptor_create_bonjour_service("_ssh._tcp", "local.");
  nw_browser_t browser = nw_browser_create(descriptor, nw_parameters_create());
  nw_browser_set_queue(browser, dispatch_queue_create("local-network", DISPATCH_QUEUE_SERIAL));
  nw_browser_set_state_changed_handler(browser, ^(nw_browser_state_t state, nw_error_t error) {
    if (error != nil && nw_error_get_error_code(error) == kDNSServiceErr_PolicyDenied) {
      dispatch_semaphore_signal(done);
    } else if (state == nw_browser_state_failed || state == nw_browser_state_cancelled) {
      dispatch_semaphore_signal(done);
    } else {
      /* ready or waiting: the answer comes with a service found or a refusal */
    }
  });
  nw_browser_set_browse_results_changed_handler(browser, ^(nw_browse_result_t old __unused, nw_browse_result_t new __unused, bool complete __unused) {
    dispatch_semaphore_signal(done);
  });
  nw_browser_start(browser);
  waitFor(done);
  nw_browser_cancel(browser);
}

/* The target opened hidden, running once it finished launching; nil when it is not installed */
static NSRunningApplication *openHidden(NSString *bundleId) {
  NSURL *url = [[NSWorkspace sharedWorkspace] URLForApplicationWithBundleIdentifier:bundleId];
  if (url == nil) {
    return nil;
  } else {
    NSWorkspaceOpenConfiguration *configuration = [NSWorkspaceOpenConfiguration configuration];
    configuration.activates = NO;
    configuration.hides = YES;
    __block NSRunningApplication *opened = nil;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [[NSWorkspace sharedWorkspace] openApplicationAtURL:url
                                          configuration:configuration
                                      completionHandler:^(NSRunningApplication *app, NSError *error __unused) {
                                        opened = app;
                                        dispatch_semaphore_signal(done);
                                      }];
    waitFor(done);
    /* its state follows on this run loop */
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:ANSWER_WAIT];
    while (opened != nil && !opened.finishedLaunching && [until timeIntervalSinceNow] > 0) {
      [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    }
    return opened;
  }
}

static int askAutomation(NSString *bundleId) {
  NSRunningApplication *opened = nil;
  if ([NSRunningApplication runningApplicationsWithBundleIdentifier:bundleId].count == 0) {
    opened = openHidden(bundleId);
  } else {
    /* it runs: asked as it is */
  }
  if (opened == nil && [NSRunningApplication runningApplicationsWithBundleIdentifier:bundleId].count == 0) {
    fprintf(stderr, "Harness: %s is not installed or did not start\n", bundleId.UTF8String);
    return 1;
  } else {
    /* the question may wait for its answer: never on the main thread */
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      automate(bundleId, true);
      dispatch_semaphore_signal(done);
    });
    waitFor(done);
    if (opened != nil) {
      [opened terminate];
    } else {
      /* it was running before: left as it was */
    }
    return 0;
  }
}

/* The first time a switch is asked for, macOS lists harness in its pane */
static void askSwitch(const char *service) {
  if (strcmp(service, "Accessibility") == 0) {
    AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef) @{(__bridge NSString *)kAXTrustedCheckOptionPrompt : @YES});
  } else if (strcmp(service, "PostEvent") == 0) {
    CGRequestPostEventAccess();
  } else if (strcmp(service, "ScreenCapture") == 0) {
    CGRequestScreenCaptureAccess();
  } else if (strcmp(service, "ListenEvent") == 0) {
    IOHIDRequestAccess(kIOHIDRequestTypeListenEvent);
  } else {
    /* not a switch */
  }
}

static BOOL isSwitch(const char *service) {
  return strcmp(service, "Accessibility") == 0 || strcmp(service, "PostEvent") == 0 || strcmp(service, "ScreenCapture") == 0 ||
         strcmp(service, "ListenEvent") == 0;
}

/* macOS 27.3 asks no question for Accessibility (nor for posting events, the same grant there): harness is added in its pane */
static BOOL accessibilityInSettingsOnly(const char *service) {
  BOOL accessibility = strcmp(service, "Accessibility") == 0 || strcmp(service, "PostEvent") == 0;
  return accessibility && [NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:(NSOperatingSystemVersion){27, 3, 0}];
}

static int openPane(const Service *service);

static int ask(const Service *service, NSString *target) {
  NSString *name = @(service->name);
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  if (accessibilityInSettingsOnly(service->name)) {
    return openPane(service);
  } else if (isSwitch(service->name)) {
    askSwitch(service->name);
  } else if ([name isEqualToString:@"Camera"] || [name isEqualToString:@"Microphone"]) {
    [AVCaptureDevice requestAccessForMediaType:[name isEqualToString:@"Camera"] ? AVMediaTypeVideo : AVMediaTypeAudio
                             completionHandler:^(BOOL granted __unused) {
                               dispatch_semaphore_signal(done);
                             }];
    waitFor(done);
  } else if ([name isEqualToString:@"Contacts"]) {
    [[CNContactStore new] requestAccessForEntityType:CNEntityTypeContacts
                                   completionHandler:^(BOOL granted __unused, NSError *error __unused) {
                                     dispatch_semaphore_signal(done);
                                   }];
    waitFor(done);
  } else if ([name isEqualToString:@"Calendars"] || [name isEqualToString:@"Reminders"]) {
    EKEventStore *store = [EKEventStore new];
    void (^answered)(BOOL, NSError *) = ^(BOOL granted __unused, NSError *error __unused) {
      dispatch_semaphore_signal(done);
    };
    if ([name isEqualToString:@"Calendars"]) {
      [store requestFullAccessToEventsWithCompletion:answered];
    } else {
      [store requestFullAccessToRemindersWithCompletion:answered];
    }
    waitFor(done);
  } else if ([name isEqualToString:@"Photos"]) {
    [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelReadWrite
                                               handler:^(PHAuthorizationStatus status __unused) {
                                                 dispatch_semaphore_signal(done);
                                               }];
    waitFor(done);
  } else if ([name isEqualToString:@"Bluetooth"]) {
    BluetoothAnswer *delegate = [BluetoothAnswer new];
    delegate.done = done;
    CBCentralManager *manager = [[CBCentralManager alloc] initWithDelegate:delegate queue:dispatch_queue_create("bluetooth", DISPATCH_QUEUE_SERIAL)];
    waitFor(done);
    (void)manager; /* kept until the answer */
  } else if ([name isEqualToString:@"LocalNetwork"]) {
    askLocalNetwork();
  } else if ([name isEqualToString:@"Automation"] && target != nil) {
    return askAutomation(target);
  } else {
    fprintf(stderr, "Harness: macOS has no question for %s%s%s: its System Settings pane (settings)\n", service->name, target != nil ? " " : "",
            target != nil ? target.UTF8String : "");
    return 2;
  }
  return 0;
}

/* ---- settings: its pane */

static int openPane(const Service *service) {
  if (service->pane == NULL) {
    fprintf(stderr, "Harness: %s has no System Settings pane of its own: macOS asks for it (request)\n", service->name);
    return 2;
  } else {
    if (accessibilityInSettingsOnly(service->name)) {
      /* no question there: the operator adds harness with + */
    } else if (isSwitch(service->name) && !fullDiskAccess()) {
      /* whether it was ever asked is not known here: asked, macOS lists harness in the pane */
      askSwitch(service->name);
    } else {
      /* harness is in its pane once asked, or never is (the permissions granted only there) */
    }
    NSString *link = [NSString stringWithFormat:@"x-apple.systempreferences:com.apple.preference.security?%s", service->pane];
    if (![[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:link]]) {
      fprintf(stderr, "Harness: %s did not open\n", link.UTF8String);
      return 1;
    } else {
      return 0;
    }
  }
}

/* ---- responsible: whom macOS asks for this process */

static int responsible(void) {
  pid_t (*responsibleFor)(pid_t) = (pid_t(*)(pid_t))dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
  if (responsibleFor == NULL) {
    fprintf(stderr, "Harness: responsibility_get_pid_responsible_for_pid is not in this system\n");
    return 1;
  } else {
    printf("{\"pid\":%d,\"responsible\":%d}\n", getpid(), responsibleFor(getpid()));
    return 0;
  }
}

int permissions(int count, char **arguments) {
  @autoreleasepool {
    const char *usage = "usage: \"Harness Launcher\" --permissions check | request <service> [target] | settings <service> [target] | responsible\n";
    const char *mode = count >= 1 ? arguments[0] : "";
    const Service *service = count >= 2 ? serviceNamed(arguments[1]) : NULL;
    NSString *target = count >= 3 ? @(arguments[2]) : nil;
    if (ownIdentifier() == nil) {
      fprintf(stderr, "Harness: not inside an app: no bundle identifier\n");
      return 1;
    } else if (strcmp(mode, "check") == 0 && count == 1) {
      return check();
    } else if (strcmp(mode, "responsible") == 0 && count == 1) {
      return responsible();
    } else if ((strcmp(mode, "request") == 0 || strcmp(mode, "settings") == 0) && (count == 2 || count == 3) && service == NULL) {
      fprintf(stderr, "Harness: no permission %s\n", arguments[1]);
      return 2;
    } else if (strcmp(mode, "request") == 0 && (count == 2 || count == 3)) {
      return ask(service, target);
    } else if (strcmp(mode, "settings") == 0 && (count == 2 || count == 3)) {
      return openPane(service);
    } else {
      fputs(usage, stderr);
      return 2;
    }
  }
}
