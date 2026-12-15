// Harness Browser.app: the system's web browser on macOS that is harness's browser. Every link
// (and HTML document) the system opens with it is handed to the machine's shared browser through
// `harness browser run <link>`; then the app quits. Its copy in ~/Applications names the harness it
// runs: Contents/Resources/harness, a link the hub writes when it places the copy and keeps current.
//
// `harness-browser --set-default`: asks macOS to make this app the default web browser (macOS asks
// the operator); prints the outcome, exits 0 when it is the default now.

#import <AppKit/AppKit.h>

/** The harness this copy runs, or nil when the copy names none. */
static NSString *harnessExecutable(void) {
  NSString *link = [[NSBundle mainBundle] pathForResource:@"harness" ofType:nil];
  if (link != nil && [[NSFileManager defaultManager] isExecutableFileAtPath:link]) {
    return link;
  } else {
    return nil;
  }
}

/** Runs `harness browser run [url]`; nil when it did it, else what went wrong. */
static NSString *openInHarness(NSString *url) {
  NSString *harness = harnessExecutable();
  if (harness == nil) {
    return @"This copy of Harness Browser names no harness: start harness once, its hub places it again.";
  } else {
    NSTask *task = [[NSTask alloc] init];
    task.executableURL = [NSURL fileURLWithPath:harness];
    task.arguments = url != nil ? @[ @"browser", @"run", url ] : @[ @"browser", @"run" ];
    NSPipe *errors = [NSPipe pipe];
    task.standardError = errors;
    task.standardOutput = [NSFileHandle fileHandleWithNullDevice];
    NSError *failure = nil;
    if (![task launchAndReturnError:&failure]) {
      return [NSString stringWithFormat:@"%@ could not start: %@", harness, failure.localizedDescription];
    } else {
      NSData *said = [errors.fileHandleForReading readDataToEndOfFile];
      [task waitUntilExit];
      if (task.terminationStatus == 0) {
        return nil;
      } else {
        NSString *text = [[NSString alloc] initWithData:said encoding:NSUTF8StringEncoding];
        return [text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
      }
    }
  }
}

/** Tells the operator a link that did not open, and why. */
static void tell(NSString *url, NSString *problem) {
  [NSApp activateIgnoringOtherApps:YES];
  NSAlert *alert = [[NSAlert alloc] init];
  alert.messageText = url != nil ? @"The link did not open in harness's browser" : @"harness's browser did not open";
  alert.informativeText = url != nil ? [NSString stringWithFormat:@"%@\n\n%@", url, problem] : problem;
  [alert addButtonWithTitle:@"OK"];
  [alert runModal];
}

@interface Handler : NSObject <NSApplicationDelegate>
@property BOOL opened;
@end

@implementation Handler

// a link or a document the system opens with this app: before the launch ends when it launched for it
- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
  self.opened = YES;
  for (NSURL *url in urls) {
    NSString *problem = openInHarness(url.absoluteString);
    if (problem != nil) {
      tell(url.absoluteString, problem);
    } else {
      // opened in harness's browser
    }
  }
  [application terminate:nil];
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
  if (!self.opened) {
    // started by itself (Finder, Dock): the browser itself, as any browser opens
    NSString *problem = openInHarness(nil);
    if (problem != nil) {
      tell(nil, problem);
    } else {
      // opened, or brought to the front
    }
    [NSApp terminate:nil];
  } else {
    // a link took it: it ends there
  }
}

@end

/** Asks macOS to make this app the default web browser; 0 when it is. */
static int setDefault(void) {
  NSURL *app = [[NSBundle mainBundle] bundleURL];
  __block NSError *outcome = nil;
  __block BOOL done = NO;
  // the answer comes on another queue: handed to the main one, whose run loop it wakes
  [[NSWorkspace sharedWorkspace] setDefaultApplicationAtURL:app
                                      toOpenURLsWithScheme:@"http"
                                         completionHandler:^(NSError *error) {
                                           dispatch_async(dispatch_get_main_queue(), ^{
                                             outcome = error;
                                             done = YES;
                                           });
                                         }];
  while (!done) {
    [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate distantFuture]];
  }
  NSURL *now = [[NSWorkspace sharedWorkspace] URLForApplicationToOpenURL:[NSURL URLWithString:@"https://example.com"]];
  if (outcome != nil) {
    fprintf(stderr, "macOS kept its browser: %s\n", outcome.localizedDescription.UTF8String);
    return 1;
  } else if (now == nil || ![now.URLByResolvingSymlinksInPath isEqual:app.URLByResolvingSymlinksInPath]) {
    fprintf(stderr, "macOS kept its browser: %s\n", now != nil ? now.path.UTF8String : "none");
    return 1;
  } else {
    printf("Harness Browser is the default web browser\n");
    return 0;
  }
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc == 2 && strcmp(argv[1], "--set-default") == 0) {
      return setDefault();
    } else {
      NSApplication *application = [NSApplication sharedApplication];
      Handler *handler = [[Handler alloc] init];
      application.delegate = handler;
      [application run];
      return 0;
    }
  }
}
