/*
 * harness-browser-holder: holds the machine's browser (docs/operations/browser.md). It runs Chrome on
 * the protocol's pipe (`--remote-debugging-pipe`: fd 3 Chrome's input, fd 4 its output, each message
 * ended by NUL) and keeps that pipe: Chrome lives as long as its holder, not as long as the hub that
 * started it. One client at a time — the hub's browser host — reaches the pipe through a unix socket.
 * Beside Chrome it runs the browser's local proxy, again after it ended.
 *
 * Simple and stable on purpose: its restart closes the browser, so a new harness talks to the holder
 * an earlier one started. It reads no message (it cuts the stream at NUL alone), decides nothing of
 * tabs, proxies or settings. Its interface (HOLDER_VERSION) is what every harness of that version
 * speaks to it:
 *
 *   harness-browser-holder --dir <run dir> --log <log dir> [--env-file <file>] -- <chrome> [args...]
 *   harness-browser-holder --spawn <program> [args...]   runs it as macOS's privacy checks see the
 *                         holder's Chrome (below), its descriptors inherited (a session's own browser:
 *                         the protocol's pipe on 3 and 4 its host's); forwards SIGTERM, SIGINT and
 *                         SIGHUP; exits with its code, or dies by its signal
 *   harness-browser-holder --responsible <pid>   (macOS) prints the process responsible for <pid>
 *
 * The run directory (0700, made by the host) holds one launch's state; the holder writes:
 *   holder.version  HOLDER_VERSION        holder.pid, chrome.pid   the processes
 *   holder.sock     the pipe for one client of this user (0600); another client is closed at once.
 *                   It appears (renamed from holder.sock.new) only after chrome.pid is written: a
 *                   client that reached it finds every process file there
 *   chrome.stderr   what Chrome writes on stderr
 * and reads `proxy-command` (the proxy's argv, NUL-separated) each time it starts the proxy: no file,
 * no proxy. It starts the proxy before Chrome, and Chrome once the proxy listens: its first start's
 * stdout is a pipe, on which it writes `ready` then (Chrome's first requests — the tabs it restores —
 * find it listening); a proxy that ends first, or says nothing in 10 s, and Chrome starts all the
 * same (its requests are refused, never sent past the proxy). The proxy gets a pipe on stdin, closed
 * when the browser ends; it is started again after
 * it ended — at once when it ended by itself with 0 (asked to give way to a new one), after 1 s
 * doubling to 30 s otherwise (reset after a minute of running). When Chrome ends: the proxy is told
 * (stdin closed, SIGTERM) and waited for, the client closed, every file of the run directory removed
 * with it, and the holder exits with Chrome's code (or dies by its signal).
 *
 * The client gets Chrome's messages whole, from the first one that begins after it connected; Chrome
 * gets the client's messages whole: a client gone in the middle of one, its rest is dropped. Without
 * a client Chrome's messages are read and dropped (Chrome never waits on a full pipe).
 *
 * SIGTERM, SIGINT and SIGHUP are passed to Chrome (its own close); the holder waits for its end.
 * `--env-file`: the environment Chrome and the proxy get (NUL-separated NAME=VALUE), the file removed
 * once read (a service manager starts the holder with an environment of its own).
 *
 * Its log: JSON lines as harness's (protocol/log.ts, source `browser-holder`), one file a day in the
 * log directory. On macOS Chrome is spawned with the responsibility disclaimed: it answers for itself
 * to the privacy checks (TCC). Its closure holds the harness it came with (HARNESS_CLOSURE): while it
 * runs, the garbage collector keeps what its proxy and the browser's extension run from.
 */

#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define HOLDER_VERSION "1"
#ifndef HARNESS_CLOSURE
#define HARNESS_CLOSURE ""
#endif

extern char **environ;

/* ---------------------------------------------------------------------------------------------- */
/* The log                                                                                         */

static const char *log_dir = NULL;

/* `text` as a JSON string's content into `out` (at most `size` bytes with its NUL). */
static void json_escape(const char *text, size_t length, char *out, size_t size) {
  size_t at = 0;
  for (size_t i = 0; i < length && at + 7 < size; i++) {
    unsigned char c = (unsigned char)text[i];
    if (c == '"' || c == '\\') {
      out[at++] = '\\';
      out[at++] = (char)c;
    } else if (c == '\n') {
      out[at++] = '\\';
      out[at++] = 'n';
    } else if (c < 0x20) {
      at += (size_t)snprintf(out + at, size - at, "\\u%04x", c);
    } else {
      out[at++] = (char)c;
    }
  }
  out[at] = '\0';
}

/* One record: `fields` is the rest of its JSON object (`"pid":12`), or empty. */
static void record(const char *level, const char *event, const char *format, ...) {
  char fields[8192] = "";
  char line[9216];
  char day[16];
  char at[32];
  char path[4096];
  struct timeval now;
  struct tm utc;
  va_list arguments;
  int fd;

  va_start(arguments, format);
  vsnprintf(fields, sizeof fields, format, arguments);
  va_end(arguments);
  gettimeofday(&now, NULL);
  gmtime_r(&now.tv_sec, &utc);
  strftime(day, sizeof day, "%Y-%m-%d", &utc);
  strftime(at, sizeof at, "%Y-%m-%dT%H:%M:%S", &utc);
  snprintf(line, sizeof line, "{\"at\":\"%s.%03dZ\",\"level\":\"%s\",\"source\":\"browser-holder\",\"event\":\"%s\",\"pid\":%d%s%s}\n", at, (int)(now.tv_usec / 1000), level, event, (int)getpid(),
           fields[0] != '\0' ? "," : "", fields);
  if (log_dir == NULL) {
    fputs(line, stderr);
  } else {
    snprintf(path, sizeof path, "%s/%s.jsonl", log_dir, day);
    fd = open(path, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0600);
    if (fd >= 0) {
      ssize_t written = write(fd, line, strlen(line));
      (void)written; /* best effort: the log never stops what it logs */
      close(fd);
    } else {
      fputs(line, stderr);
    }
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Buffers                                                                                         */

typedef struct {
  char *data;
  size_t length;
  size_t capacity;
} Buffer;

static void append(Buffer *buffer, const char *data, size_t length) {
  if (buffer->length + length > buffer->capacity) {
    size_t capacity = buffer->capacity > 0 ? buffer->capacity : 65536;
    while (capacity < buffer->length + length) {
      capacity *= 2;
    }
    char *grown = realloc(buffer->data, capacity);
    if (grown == NULL) {
      record("error", "out_of_memory", "\"bytes\":%zu", capacity);
      abort();
    } else {
      buffer->data = grown;
      buffer->capacity = capacity;
    }
  } else {
    /* room enough */
  }
  memcpy(buffer->data + buffer->length, data, length);
  buffer->length += length;
}

static void consume(Buffer *buffer, size_t length) {
  memmove(buffer->data, buffer->data + length, buffer->length - length);
  buffer->length -= length;
}

/* The length of the whole messages at the start of `buffer` (up to its last NUL, included). */
static size_t whole(const Buffer *buffer) {
  for (size_t i = buffer->length; i > 0; i--) {
    if (buffer->data[i - 1] == '\0') {
      return i;
    } else {
      /* a message not ended yet */
    }
  }
  return 0;
}

/* Writes what it can without blocking; false: the other end is gone. */
static int drain(int fd, Buffer *buffer) {
  while (buffer->length > 0) {
    ssize_t written = write(fd, buffer->data, buffer->length);
    if (written > 0) {
      consume(buffer, (size_t)written);
    } else if (written < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      return 1;
    } else if (written < 0 && errno == EINTR) {
      /* again */
    } else {
      return 0;
    }
  }
  return 1;
}

/* ---------------------------------------------------------------------------------------------- */
/* Processes                                                                                       */

static int signal_pipe[2] = {-1, -1};

static void on_signal(int sig) {
  unsigned char byte = (unsigned char)sig;
  int saved = errno;
  ssize_t written = write(signal_pipe[1], &byte, 1);
  (void)written; /* a full pipe has a wake-up in it already */
  errno = saved;
}

static void nonblocking(int fd) {
  fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
}

/* A descriptor of the holder's own, above the ones a child gets, closed in children. */
static int own(int fd) {
  int moved = fcntl(fd, F_DUPFD_CLOEXEC, 10);
  close(fd);
  return moved;
}

static int spawn_attributes(posix_spawnattr_t *attributes, int disclaimed) {
  sigset_t none;
  sigset_t defaults;
  int failed = posix_spawnattr_init(attributes);
  if (failed != 0) {
    return failed;
  } else {
    /* a child starts with no signal blocked, and SIGPIPE (ignored here) its default */
    sigemptyset(&none);
    sigemptyset(&defaults);
    sigaddset(&defaults, SIGPIPE);
    posix_spawnattr_setsigmask(attributes, &none);
    posix_spawnattr_setsigdefault(attributes, &defaults);
    posix_spawnattr_setflags(attributes, POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF);
#ifdef __APPLE__
    if (disclaimed) {
      int (*disclaim)(posix_spawnattr_t *, int) = (int (*)(posix_spawnattr_t *, int))dlsym(RTLD_DEFAULT, "responsibility_spawnattrs_setdisclaim");
      if (disclaim == NULL) {
        record("warn", "disclaim_missing", "");
        return 0;
      } else {
        return disclaim(attributes, 1);
      }
    } else {
      return 0;
    }
#else
    (void)disclaimed;
    return 0;
#endif
  }
}

static char *joined(const char *dir, const char *name) {
  char *path = malloc(strlen(dir) + strlen(name) + 2);
  sprintf(path, "%s/%s", dir, name);
  return path;
}

static void write_file(const char *dir, const char *name, const char *text) {
  char *path = joined(dir, name);
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  if (fd >= 0) {
    ssize_t written = write(fd, text, strlen(text));
    (void)written;
    close(fd);
  } else {
    record("warn", "file_unwritten", "\"file\":\"%s\",\"error\":\"%s\"", name, strerror(errno));
  }
  free(path);
}

/* The proxy: its argv from the run directory, read at each start. */
static pid_t proxy = 0;
static int proxy_input = -1;
static time_t proxy_started = 0;
static int proxy_delay = 0;
static time_t proxy_due = 0;

/* How long Chrome waits for its proxy to listen, at most. */
#define PROXY_READY_LIMIT_MS 10000

/*
 * Starts the proxy. `ready`: its first start's, before Chrome — its stdout a pipe whose reading end
 * is returned there (-1 when no proxy started); else its stdout is /dev/null.
 */
static void start_proxy(const char *dir, int *ready) {
  if (ready != NULL) {
    *ready = -1;
  } else {
    /* a start again: nothing waits for it */
  }
  char *path = joined(dir, "proxy-command");
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  free(path);
  if (fd < 0) {
    record("info", "proxy_missing", "");
  } else {
    Buffer command = {0};
    char chunk[4096];
    ssize_t got;
    while ((got = read(fd, chunk, sizeof chunk)) > 0) {
      append(&command, chunk, (size_t)got);
    }
    close(fd);
    append(&command, "\0", 1);
    size_t count = 0;
    for (size_t i = 0; i < command.length; i++) {
      count += command.data[i] == '\0' && i > 0 && command.data[i - 1] != '\0' ? 1 : 0;
    }
    char **argv = calloc(count + 1, sizeof(char *));
    size_t index = 0;
    for (size_t i = 0; i < command.length && index < count; i++) {
      if (command.data[i] != '\0' && (i == 0 || command.data[i - 1] == '\0')) {
        argv[index++] = command.data + i;
      } else {
        /* inside an argument */
      }
    }
    if (count == 0) {
      record("warn", "proxy_missing", "\"why\":\"proxy-command is empty\"");
    } else {
      int input[2];
      int said[2] = {-1, -1};
      posix_spawnattr_t attributes;
      posix_spawn_file_actions_t actions;
      int failed;
      if (pipe(input) != 0) {
        record("error", "proxy_failed", "\"error\":\"pipe: %s\"", strerror(errno));
      } else if (ready != NULL && pipe(said) != 0) {
        record("error", "proxy_failed", "\"error\":\"pipe: %s\"", strerror(errno));
        close(input[0]);
        close(input[1]);
      } else if ((failed = spawn_attributes(&attributes, 0)) != 0) {
        record("error", "proxy_failed", "\"error\":\"attributes: %s\"", strerror(failed));
        close(input[0]);
        close(input[1]);
        if (said[0] >= 0) {
          close(said[0]);
          close(said[1]);
        } else {
          /* no pipe for its word */
        }
      } else {
        int reading = own(input[0]);
        int writing = own(input[1]);
        int listening = said[0] >= 0 ? own(said[0]) : -1;
        int saying = said[1] >= 0 ? own(said[1]) : -1;
        posix_spawn_file_actions_init(&actions);
        posix_spawn_file_actions_adddup2(&actions, reading, 0);
        if (saying >= 0) {
          posix_spawn_file_actions_adddup2(&actions, saying, 1);
        } else {
          posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0);
        }
        posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0);
        failed = posix_spawn(&proxy, argv[0], &actions, &attributes, argv, environ);
        posix_spawn_file_actions_destroy(&actions);
        posix_spawnattr_destroy(&attributes);
        close(reading);
        if (saying >= 0) {
          close(saying); /* the proxy's alone: its end closes the pipe */
        } else {
          /* its stdout is /dev/null */
        }
        if (failed != 0) {
          if (listening >= 0) {
            close(listening);
          } else {
            /* nothing waits for it */
          }
          char shown[1024];
          json_escape(argv[0], strlen(argv[0]), shown, sizeof shown);
          record("error", "proxy_failed", "\"command\":\"%s\",\"error\":\"%s\"", shown, strerror(failed));
          close(writing);
          proxy = 0;
          proxy_delay = proxy_delay == 0 ? 1 : (proxy_delay * 2 > 30 ? 30 : proxy_delay * 2);
          proxy_due = time(NULL) + proxy_delay;
        } else {
          proxy_input = writing;
          proxy_started = time(NULL);
          record("info", "proxy_start", "\"proxy\":%d", (int)proxy);
          if (ready != NULL) {
            *ready = listening;
          } else {
            /* a start again: nothing waits for it */
          }
        }
      }
    }
    free(argv);
    free(command.data);
  }
}

/* Milliseconds of the monotonic clock. */
static long long now_ms(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (long long)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

/*
 * Before Chrome: the proxy's word that it listens (`ready` on the pipe), its end (the pipe closed),
 * or PROXY_READY_LIMIT_MS; told, then Chrome starts whichever came. -1: no proxy started.
 */
static void wait_for_proxy(int ready) {
  if (ready < 0) {
    /* no proxy: Chrome at once */
  } else {
    record("info", "proxy_wait", "");
    long long until = now_ms() + PROXY_READY_LIMIT_MS;
    char said[64];
    size_t length = 0;
    const char *outcome = NULL;
    while (outcome == NULL) {
      long long left = until - now_ms();
      struct pollfd fd = {.fd = ready, .events = POLLIN};
      int got = left > 0 ? poll(&fd, 1, (int)left) : 0;
      if (got < 0 && errno == EINTR) {
        /* a signal: the main loop's, from its pipe */
      } else if (got < 0) {
        outcome = "poll";
      } else if (got == 0) {
        outcome = "limit";
      } else {
        ssize_t read_now = read(ready, said + length, sizeof said - 1 - length);
        if (read_now <= 0) {
          outcome = "exit";
        } else {
          length += (size_t)read_now;
          said[length] = '\0';
          if (strstr(said, "ready\n") != NULL) {
            outcome = "ready";
          } else if (length >= sizeof said - 1) {
            outcome = "unknown";
          } else {
            /* more to come */
          }
        }
      }
    }
    close(ready);
    if (strcmp(outcome, "ready") == 0) {
      record("info", "proxy_ready", "");
    } else {
      record("warn", "proxy_not_ready", "\"why\":\"%s\"", outcome);
    }
  }
}

/* The proxy ended: told, and started again in its time. */
static void proxy_ended(int status) {
  int code = WIFEXITED(status) ? WEXITSTATUS(status) : -1;
  if (WIFEXITED(status)) {
    record(code == 0 ? "info" : "warn", "proxy_exit", "\"code\":%d", code);
  } else {
    record("warn", "proxy_exit", "\"signal\":%d", WIFSIGNALED(status) ? WTERMSIG(status) : 0);
  }
  close(proxy_input);
  proxy_input = -1;
  proxy = 0;
  if (code == 0) {
    proxy_delay = 0; /* it gave way to a new one */
  } else if (time(NULL) - proxy_started >= 60) {
    proxy_delay = 1;
  } else {
    proxy_delay = proxy_delay == 0 ? 1 : (proxy_delay * 2 > 30 ? 30 : proxy_delay * 2);
  }
  proxy_due = time(NULL) + proxy_delay;
}

/* Removes every file of the run directory, then the directory. */
static void clear(const char *dir) {
  DIR *listing = opendir(dir);
  if (listing != NULL) {
    struct dirent *entry;
    while ((entry = readdir(listing)) != NULL) {
      if (strcmp(entry->d_name, ".") != 0 && strcmp(entry->d_name, "..") != 0) {
        char *path = joined(dir, entry->d_name);
        unlink(path);
        free(path);
      } else {
        /* the directory itself, its parent */
      }
    }
    closedir(listing);
    rmdir(dir);
  } else {
    /* gone already */
  }
}

/* The last bytes Chrome wrote on stderr, as a JSON string's content. */
static void stderr_tail(const char *dir, char *out, size_t size) {
  char *path = joined(dir, "chrome.stderr");
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  free(path);
  out[0] = '\0';
  if (fd >= 0) {
    char tail[2048];
    off_t end = lseek(fd, 0, SEEK_END);
    off_t from = end > (off_t)sizeof tail ? end - (off_t)sizeof tail : 0;
    ssize_t got = pread(fd, tail, sizeof tail, from);
    close(fd);
    if (got > 0) {
      json_escape(tail, (size_t)got, out, size);
    } else {
      /* it wrote nothing */
    }
  } else {
    /* none */
  }
}

/* Whether a connected client is a process of this user. */
static int own_user(int client) {
#ifdef __APPLE__
  uid_t uid;
  gid_t gid;
  return getpeereid(client, &uid, &gid) == 0 && uid == getuid();
#else
  struct ucred credentials;
  socklen_t length = sizeof credentials;
  return getsockopt(client, SOL_SOCKET, SO_PEERCRED, &credentials, &length) == 0 && credentials.uid == getuid();
#endif
}

static int responsible(const char *argument) {
#ifdef __APPLE__
  pid_t (*of)(pid_t) = (pid_t (*)(pid_t))dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
  if (of == NULL) {
    fprintf(stderr, "harness-browser-holder: responsibility_get_pid_responsible_for_pid is not in this system\n");
    return 1;
  } else {
    printf("%d\n", (int)of((pid_t)atoi(argument)));
    return 0;
  }
#else
  (void)argument;
  fprintf(stderr, "harness-browser-holder: --responsible is macOS's\n");
  return 1;
#endif
}

static pid_t spawned = 0;

static void forward(int sig) {
  if (spawned > 0) {
    kill(spawned, sig);
  } else {
    /* not started yet: nothing to forward to */
  }
}

/* --spawn: the program run with the responsibility disclaimed, waited for, its end told as its own. */
static int spawn_only(char **argv) {
  posix_spawnattr_t attributes;
  int failed = spawn_attributes(&attributes, 1);
  if (failed != 0) {
    fprintf(stderr, "harness-browser-holder: %s\n", strerror(failed));
    return 1;
  } else {
    signal(SIGTERM, forward);
    signal(SIGINT, forward);
    signal(SIGHUP, forward);
    failed = posix_spawn(&spawned, argv[0], NULL, &attributes, argv, environ);
    posix_spawnattr_destroy(&attributes);
    if (failed != 0) {
      fprintf(stderr, "harness-browser-holder: %s: %s\n", argv[0], strerror(failed));
      return 127;
    } else {
      int status = 0;
      while (waitpid(spawned, &status, 0) < 0) {
        if (errno != EINTR) {
          fprintf(stderr, "harness-browser-holder: waitpid: %s\n", strerror(errno));
          return 1;
        } else {
          /* a forwarded signal interrupted the wait: wait on */
        }
      }
      if (WIFEXITED(status)) {
        return WEXITSTATUS(status);
      } else if (WIFSIGNALED(status)) {
        signal(WTERMSIG(status), SIG_DFL);
        raise(WTERMSIG(status));
        return 128 + WTERMSIG(status);
      } else {
        return 1;
      }
    }
  }
}

/* The environment of the file (NUL-separated NAME=VALUE), the file removed. */
static int load_environment(const char *file) {
  int fd = open(file, O_RDONLY | O_CLOEXEC);
  if (fd < 0) {
    fprintf(stderr, "harness-browser-holder: %s: %s\n", file, strerror(errno));
    return 0;
  } else {
    Buffer text = {0};
    char chunk[4096];
    ssize_t got;
    while ((got = read(fd, chunk, sizeof chunk)) > 0) {
      append(&text, chunk, (size_t)got);
    }
    close(fd);
    unlink(file);
    append(&text, "\0", 1);
    /* a fresh environment, the file's alone (its strings kept for the process's life) */
    size_t count = 0;
    for (size_t i = 0; i < text.length; i += strlen(text.data + i) + 1) {
      count += strchr(text.data + i, '=') != NULL ? 1 : 0;
    }
    char **variables = calloc(count + 1, sizeof(char *));
    size_t index = 0;
    for (size_t i = 0; i < text.length; i += strlen(text.data + i) + 1) {
      if (strchr(text.data + i, '=') != NULL) {
        variables[index++] = text.data + i;
      } else {
        /* an empty entry */
      }
    }
    environ = variables;
    return 1;
  }
}

int main(int argc, char **argv) {
  const char *dir = NULL;
  const char *environment = NULL;
  int first = 0;

  if (argc == 3 && strcmp(argv[1], "--responsible") == 0) {
    return responsible(argv[2]);
  } else if (argc >= 3 && strcmp(argv[1], "--spawn") == 0) {
    return spawn_only(argv + 2);
  } else if (argc == 2 && strcmp(argv[1], "--version") == 0) {
    printf("%s %s\n", HOLDER_VERSION, HARNESS_CLOSURE);
    return 0;
  } else {
    for (int i = 1; i < argc; i++) {
      if (strcmp(argv[i], "--dir") == 0 && i + 1 < argc) {
        dir = argv[++i];
      } else if (strcmp(argv[i], "--log") == 0 && i + 1 < argc) {
        log_dir = argv[++i];
      } else if (strcmp(argv[i], "--env-file") == 0 && i + 1 < argc) {
        environment = argv[++i];
      } else if (strcmp(argv[i], "--") == 0 && i + 1 < argc) {
        first = i + 1;
        break;
      } else {
        fprintf(stderr, "harness-browser-holder: unknown argument %s\n", argv[i]);
        return 2;
      }
    }
  }
  if (dir == NULL || first == 0) {
    fprintf(stderr, "usage: harness-browser-holder --dir <run dir> --log <log dir> [--env-file <file>] -- <chrome> [args...] | --responsible <pid> | --version\n");
    return 2;
  } else if (environment != NULL && !load_environment(environment)) {
    return 1;
  } else {
    /* its own session: a signal to the group that started it never reaches it */
    setsid();
  }

  int listener;
  pid_t chrome = 0;
  int to_chrome = -1;
  int from_chrome = -1;
  {
    struct sockaddr_un address;
    char *path = joined(dir, "holder.sock.new");
    char *socket_path = joined(dir, "holder.sock");
    char pid[32];
    int in[2];
    int out[2];
    posix_spawnattr_t attributes;
    posix_spawn_file_actions_t actions;
    char *stderr_path = joined(dir, "chrome.stderr");
    int failed;

    mkdir(log_dir != NULL ? log_dir : dir, 0700); /* the host makes it; one gone meanwhile is made again */
    signal(SIGPIPE, SIG_IGN);
    if (pipe(signal_pipe) != 0) {
      record("error", "holder_failed", "\"error\":\"pipe: %s\"", strerror(errno));
      return 1;
    } else {
      signal_pipe[0] = own(signal_pipe[0]);
      signal_pipe[1] = own(signal_pipe[1]);
      nonblocking(signal_pipe[0]);
      nonblocking(signal_pipe[1]);
      /* before any child: an end that comes at once is not missed (a child's are its defaults again) */
      signal(SIGCHLD, on_signal);
      signal(SIGTERM, on_signal);
      signal(SIGINT, on_signal);
      signal(SIGHUP, on_signal);
    }
    record("info", "holder_start", "\"version\":\"%s\"", HOLDER_VERSION);
    write_file(dir, "holder.version", HOLDER_VERSION "\n");
    snprintf(pid, sizeof pid, "%d\n", (int)getpid());
    write_file(dir, "holder.pid", pid);

    memset(&address, 0, sizeof address);
    address.sun_family = AF_UNIX;
    if (strlen(path) >= sizeof address.sun_path) {
      record("error", "holder_failed", "\"error\":\"the socket's path is too long\"");
      clear(dir);
      return 1;
    } else {
      strcpy(address.sun_path, path);
    }
    unlink(path);
    listener = socket(AF_UNIX, SOCK_STREAM, 0);
    if (listener < 0 || bind(listener, (struct sockaddr *)&address, sizeof address) != 0 || chmod(path, 0600) != 0 || listen(listener, 4) != 0) {
      record("error", "holder_failed", "\"error\":\"the socket: %s\"", strerror(errno));
      clear(dir);
      return 1;
    } else {
      listener = own(listener);
      nonblocking(listener);
    }

    /* the proxy first, Chrome once it listens: the tabs Chrome restores ask for their pages at once */
    {
      int ready;
      start_proxy(dir, &ready);
      wait_for_proxy(ready);
    }

    if (pipe(in) != 0 || pipe(out) != 0) {
      record("error", "holder_failed", "\"error\":\"pipe: %s\"", strerror(errno));
      clear(dir);
      return 1;
    } else if ((failed = spawn_attributes(&attributes, 1)) != 0) {
      record("error", "holder_failed", "\"error\":\"attributes: %s\"", strerror(failed));
      clear(dir);
      return 1;
    } else {
      int chrome_in = own(in[0]);
      int chrome_out = own(out[1]);
      to_chrome = own(in[1]);
      from_chrome = own(out[0]);
      posix_spawn_file_actions_init(&actions);
      posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0);
      posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0);
      posix_spawn_file_actions_addopen(&actions, 2, stderr_path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
      posix_spawn_file_actions_adddup2(&actions, chrome_in, 3);
      posix_spawn_file_actions_adddup2(&actions, chrome_out, 4);
      failed = posix_spawn(&chrome, argv[first], &actions, &attributes, argv + first, environ);
      posix_spawn_file_actions_destroy(&actions);
      posix_spawnattr_destroy(&attributes);
      close(chrome_in);
      close(chrome_out);
      free(stderr_path);
      if (failed != 0) {
        char shown[1024];
        json_escape(argv[first], strlen(argv[first]), shown, sizeof shown);
        record("error", "chrome_failed", "\"command\":\"%s\",\"error\":\"%s\"", shown, strerror(failed));
        clear(dir);
        return 127;
      } else {
        snprintf(pid, sizeof pid, "%d\n", (int)chrome);
        write_file(dir, "chrome.pid", pid);
        record("info", "chrome_start", "\"chrome\":%d", (int)chrome);
        nonblocking(to_chrome);
        nonblocking(from_chrome);
      }
    }

    /* the socket under its name last: a client that finds it finds chrome.pid too */
    if (rename(path, socket_path) != 0) {
      record("error", "holder_failed", "\"error\":\"the socket's name: %s\"", strerror(errno));
      kill(chrome, SIGTERM);
      clear(dir);
      return 1;
    } else {
      /* the host waiting for it connects now */
    }
    free(path);
    free(socket_path);
  }

  Buffer chrome_said = {0};
  Buffer for_client = {0};
  Buffer client_said = {0};
  Buffer for_chrome = {0};
  int client = -1;
  int chrome_open = 1;
  int status = 0;
  int ended = 0;

  while (!ended) {
    struct pollfd fds[5];
    int count = 0;
    int timeout = -1;
    fds[count++] = (struct pollfd){.fd = signal_pipe[0], .events = POLLIN};
    fds[count++] = (struct pollfd){.fd = listener, .events = POLLIN};
    fds[count++] = (struct pollfd){.fd = chrome_open ? from_chrome : -1, .events = POLLIN};
    fds[count++] = (struct pollfd){.fd = to_chrome, .events = for_chrome.length > 0 ? POLLOUT : 0};
    fds[count++] = (struct pollfd){.fd = client, .events = (short)(POLLIN | (for_client.length > 0 ? POLLOUT : 0))};
    if (proxy == 0 && proxy_due > 0) {
      time_t left = proxy_due - time(NULL);
      timeout = left > 0 ? (int)left * 1000 : 0;
    } else {
      /* nothing due */
    }
    if (poll(fds, (nfds_t)count, timeout) < 0 && errno != EINTR) {
      record("error", "holder_failed", "\"error\":\"poll: %s\"", strerror(errno));
      break;
    } else {
      /* what is ready, below */
    }

    if (fds[0].revents & POLLIN) {
      unsigned char signals[64];
      ssize_t got = read(signal_pipe[0], signals, sizeof signals);
      for (ssize_t i = 0; i < got; i++) {
        if (signals[i] == SIGCHLD) {
          pid_t done;
          int child_status;
          while ((done = waitpid(-1, &child_status, WNOHANG)) > 0) {
            if (done == chrome) {
              status = child_status;
              ended = 1;
            } else if (done == proxy) {
              proxy_ended(child_status);
            } else {
              /* not ours */
            }
          }
        } else if (chrome > 0) {
          kill(chrome, signals[i]); /* Chrome's own close */
        } else {
          /* no Chrome yet: a kill of pid 0 would be the whole group's */
        }
      }
    } else {
      /* no signal */
    }

    if (proxy == 0 && proxy_due > 0 && time(NULL) >= proxy_due && !ended) {
      proxy_due = 0;
      start_proxy(dir, NULL);
    } else {
      /* running, or not due */
    }

    if (fds[1].revents & POLLIN) {
      int accepted = accept(listener, NULL, NULL);
      if (accepted < 0) {
        /* gone before it was taken */
      } else if (!own_user(accepted)) {
        record("warn", "client_refused", "\"why\":\"another user\"");
        close(accepted);
      } else if (client >= 0) {
        record("info", "client_refused", "\"why\":\"a client is connected\"");
        close(accepted);
      } else {
        client = own(accepted);
        nonblocking(client);
        record("info", "client_connected", "");
      }
    } else {
      /* no one new */
    }

    if (fds[2].revents & (POLLIN | POLLHUP | POLLERR)) {
      char chunk[65536];
      ssize_t got = read(from_chrome, chunk, sizeof chunk);
      if (got > 0) {
        append(&chrome_said, chunk, (size_t)got);
        size_t ready = whole(&chrome_said);
        if (ready > 0 && client >= 0) {
          append(&for_client, chrome_said.data, ready);
        } else {
          /* no client: Chrome's messages go nowhere */
        }
        consume(&chrome_said, ready);
      } else if (got == 0 || (errno != EAGAIN && errno != EINTR)) {
        chrome_open = 0; /* its end comes as its exit */
      } else {
        /* nothing yet */
      }
    } else {
      /* Chrome said nothing */
    }

    if (client >= 0 && (fds[4].revents & (POLLIN | POLLHUP | POLLERR))) {
      char chunk[65536];
      ssize_t got = read(client, chunk, sizeof chunk);
      if (got > 0) {
        append(&client_said, chunk, (size_t)got);
        size_t ready = whole(&client_said);
        append(&for_chrome, client_said.data, ready);
        consume(&client_said, ready);
      } else if (got == 0 || (errno != EAGAIN && errno != EINTR)) {
        if (client_said.length > 0) {
          record("warn", "message_dropped", "\"direction\":\"to_chrome\",\"bytes\":%zu", client_said.length);
        } else {
          /* it left between messages */
        }
        if (for_client.length > 0) {
          record("info", "message_dropped", "\"direction\":\"to_client\",\"bytes\":%zu", for_client.length);
        } else {
          /* nothing was on its way to it */
        }
        client_said.length = 0;
        for_client.length = 0;
        close(client);
        client = -1;
        record("info", "client_gone", "");
      } else {
        /* nothing yet */
      }
    } else {
      /* the client said nothing */
    }

    if (client >= 0 && for_client.length > 0 && !drain(client, &for_client)) {
      for_client.length = 0; /* its end is read above, next turn */
    } else {
      /* written, or waiting for room */
    }
    if (for_chrome.length > 0 && !drain(to_chrome, &for_chrome)) {
      for_chrome.length = 0; /* Chrome is going: its exit comes */
    } else {
      /* written, or waiting for room */
    }
  }

  /* Chrome ended: no one is taken any more, its proxy ends with it, then everything of this launch */
  {
    char *path = joined(dir, "holder.sock");
    close(listener);
    unlink(path);
    free(path);
  }
  if (proxy > 0) {
    close(proxy_input);
    kill(proxy, SIGTERM);
    int proxy_status;
    while (waitpid(proxy, &proxy_status, 0) < 0 && errno == EINTR) {
      /* again */
    }
    record("info", "proxy_exit", "\"code\":%d", WIFEXITED(proxy_status) ? WEXITSTATUS(proxy_status) : -1);
  } else {
    /* not running */
  }
  if (client >= 0) {
    close(client);
  } else {
    /* none */
  }
  {
    char tail[4096];
    stderr_tail(dir, tail, sizeof tail);
    if (WIFEXITED(status)) {
      record(WEXITSTATUS(status) == 0 ? "info" : "warn", "chrome_exit", "\"code\":%d%s%s%s", WEXITSTATUS(status), WEXITSTATUS(status) != 0 ? ",\"stderr\":\"" : "", WEXITSTATUS(status) != 0 ? tail : "",
             WEXITSTATUS(status) != 0 ? "\"" : "");
    } else {
      record("warn", "chrome_exit", "\"signal\":%d,\"stderr\":\"%s\"", WIFSIGNALED(status) ? WTERMSIG(status) : 0, tail);
    }
  }
  clear(dir);
  record("info", "holder_end", "");
  if (WIFEXITED(status)) {
    return WEXITSTATUS(status);
  } else if (WIFSIGNALED(status)) {
    signal(WTERMSIG(status), SIG_DFL);
    raise(WTERMSIG(status));
    return 128 + WTERMSIG(status);
  } else {
    return 1;
  }
}
