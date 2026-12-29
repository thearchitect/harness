/*
 * Harness: the main executable of Harness.app (docs/operations/install.md, "The Harness app"). macOS
 * asks the app whose executable started a process tree — its responsible process — for the
 * privacy permissions of everything in that tree, and binds a grant to the app's signature: this
 * program, inside the copy harness signs, is that process for harness's windows and its hub.
 *
 *   Harness [kitty's arguments...]     the window: kitty beside this program (its real path), with
 *                                      the PATH nixpkgs' kitty wrapper adds (KITTY_PATH_SUFFIX,
 *                                      kitty-path.py), exec'd with the arguments as they are
 *   Harness --launch <command...>      the command through the user's login shell (`-l -c 'exec
 *                                      <command...>'`: the shell becomes the command), as this
 *                                      process's child, this process its parent: SIGTERM, SIGINT
 *                                      and SIGHUP passed on; its exit code, or 128+N for its signal
 *                                      N; LANG=en_US.UTF-8 when unset. launchd's environment is
 *                                      bare, and what the command runs needs the user's PATH and
 *                                      variables: `-l` without `-i` (no terminal to be interactive in)
 *   Harness --swap <a> <b>             two directories exchanged at once (renamex_np RENAME_SWAP):
 *                                      a new copy of the app takes the place of the old one
 *   Harness --permissions <mode...>    Harness.app's privacy permissions (permissions.m): this
 *                                      program again, its responsibility disclaimed, as
 *                                      `--permissions-own <mode...>` — so that it answers for
 *                                      itself, never for the app that started it (a terminal, a
 *                                      hub before it runs as the app's service)
 *
 * Service flags start with `--`, as kitty's own do: a flag not listed here is kitty's.
 */
#include <errno.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <pwd.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <dlfcn.h>
#include <unistd.h>

#include "kitty-path.h"
#include "permissions.h"

extern char **environ;

/* PATH with `suffix` at its end, as makeBinaryWrapper's --suffix: added when absent; an element
 * that is the suffix already moves to the end. */
static void suffix_path(const char *suffix) {
  const char *existing = getenv("PATH");
  if (existing == NULL || existing[0] == '\0') {
    setenv("PATH", suffix, 1);
  } else {
    size_t length = strlen(suffix);
    const char *found = NULL;
    for (const char *at = strstr(existing, suffix); at != NULL && found == NULL; at = strstr(at + 1, suffix)) {
      int left = at == existing || at[-1] == ':';
      int right = at[length] == '\0' || at[length] == ':';
      if (left && right) {
        found = at;
      } else {
        /* a part of another element: look further */
      }
    }
    char *value = NULL;
    if (found == NULL) {
      asprintf(&value, "%s:%s", existing, suffix);
    } else if (found[length] == '\0') {
      value = strdup(existing); /* the last element already */
    } else {
      asprintf(&value, "%.*s%s:%s", (int)(found - existing), existing, found + length + 1, suffix);
    }
    if (value == NULL) {
      fprintf(stderr, "Harness: out of memory\n");
      exit(1);
    } else {
      setenv("PATH", value, 1);
      free(value);
    }
  }
}

/* This program's real path (the copy's, never a store path) into `real`: false when not known. */
static int own_path(char real[PATH_MAX]) {
  char executable[PATH_MAX];
  uint32_t size = sizeof executable;
  if (_NSGetExecutablePath(executable, &size) != 0 || realpath(executable, real) == NULL) {
    fprintf(stderr, "Harness: its own path is not known\n");
    return 0;
  } else {
    return 1;
  }
}

/* The window: the kitty beside this program's real path. */
static int window(char **argv) {
  char real[PATH_MAX];
  if (!own_path(real)) {
    return 127;
  } else {
    char *slash = strrchr(real, '/');
    char kitty[PATH_MAX];
    snprintf(kitty, sizeof kitty, "%.*s/kitty", (int)(slash - real), real);
    suffix_path(KITTY_PATH_SUFFIX);
    execv(kitty, argv); /* argv[0] as it is: kitty's own --inherit-argv0 */
    fprintf(stderr, "Harness: %s: %s\n", kitty, strerror(errno));
    return 127;
  }
}

static volatile sig_atomic_t child = 0;
static volatile sig_atomic_t pending = 0;

static void forward(int sig) {
  if (child > 0) {
    kill(child, sig);
  } else {
    pending = sig; /* not started yet: passed on once it is */
  }
}

/*
 * The command as this process's child, signals passed on, its end as this process's exit code.
 * `disclaimed`: the child answers for itself to macOS's privacy checks (its responsibility
 * disclaimed through libquarantine's private responsibility_spawnattrs_setdisclaim, the way
 * launchd starts an app), else this process answers for it.
 */
static int spawn_and_wait(char **command, int disclaimed) {
  signal(SIGTERM, forward);
  signal(SIGINT, forward);
  signal(SIGHUP, forward);
  posix_spawnattr_t attributes;
  posix_spawnattr_init(&attributes);
  sigset_t defaults;
  sigemptyset(&defaults);
  sigaddset(&defaults, SIGTERM);
  sigaddset(&defaults, SIGINT);
  sigaddset(&defaults, SIGHUP);
  sigset_t none;
  sigemptyset(&none);
  posix_spawnattr_setsigdefault(&attributes, &defaults);
  posix_spawnattr_setsigmask(&attributes, &none);
  posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK);
  int (*disclaim)(posix_spawnattr_t *, int) = disclaimed ? (int (*)(posix_spawnattr_t *, int))dlsym(RTLD_DEFAULT, "responsibility_spawnattrs_setdisclaim") : NULL;
  if (disclaimed && disclaim == NULL) {
    posix_spawnattr_destroy(&attributes);
    fprintf(stderr, "Harness: responsibility_spawnattrs_setdisclaim is not in this system\n");
    return 1;
  } else if (disclaimed) {
    disclaim(&attributes, 1);
  } else {
    /* this process answers for its child */
  }
  pid_t pid = 0;
  int failed = posix_spawnp(&pid, command[0], NULL, &attributes, command, environ);
  posix_spawnattr_destroy(&attributes);
  if (failed != 0) {
    fprintf(stderr, "Harness: %s: %s\n", command[0], strerror(failed));
    return 127;
  } else {
    child = pid;
    if (pending != 0) {
      kill(pid, pending);
    } else {
      /* no signal came before it started */
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
      if (errno != EINTR) {
        fprintf(stderr, "Harness: waitpid: %s\n", strerror(errno));
        return 1;
      } else {
        /* a passed-on signal interrupted the wait: wait on */
      }
    }
    if (WIFEXITED(status)) {
      return WEXITSTATUS(status);
    } else if (WIFSIGNALED(status)) {
      return 128 + WTERMSIG(status);
    } else {
      return 1;
    }
  }
}

/* The user's login shell: $SHELL (launchd gives a job the account's), else the account's, when
 * executable; NULL when neither is. */
static const char *login_shell(void) {
  struct passwd *account = getpwuid(getuid());
  const char *own = account != NULL ? account->pw_shell : NULL;
  const char *given = getenv("SHELL");
  if (given != NULL && given[0] != '\0' && access(given, X_OK) == 0) {
    return given;
  } else if (own != NULL && own[0] != '\0' && access(own, X_OK) == 0) {
    return own;
  } else {
    fprintf(stderr, "Harness: no login shell for %s\n", account != NULL ? account->pw_name : "this user");
    return NULL;
  }
}

/* `exec 'w1' 'w2'...` for `-c`, alike in sh, bash, zsh and fish: single quotes, nothing inside them
 * that fish reads otherwise; NULL for a word with ' or \ (told) or out of memory. */
static char *exec_line(char **command) {
  size_t length = strlen("exec") + 1;
  for (char **word = command; *word != NULL; word++) {
    if (strchr(*word, '\'') != NULL || strchr(*word, '\\') != NULL) {
      fprintf(stderr, "Harness: %s: a word with ' or \\ cannot go through the login shell\n", *word);
      return NULL;
    } else {
      length += strlen(*word) + 3; /* a space and two quotes */
    }
  }
  char *line = malloc(length);
  if (line == NULL) {
    fprintf(stderr, "Harness: out of memory\n");
    return NULL;
  } else {
    strcpy(line, "exec");
    for (char **word = command; *word != NULL; word++) {
      strcat(line, " '");
      strcat(line, *word);
      strcat(line, "'");
    }
    return line;
  }
}

/* --launch: the command through the login shell, as this process's child; this process answers for it. */
static int launch(char **command) {
  setenv("LANG", "en_US.UTF-8", 0);
  const char *shell = login_shell();
  char *line = shell != NULL ? exec_line(command) : NULL;
  if (shell == NULL || line == NULL) {
    return 1;
  } else {
    char *arguments[] = {(char *)shell, "-l", "-c", line, NULL};
    int code = spawn_and_wait(arguments, 0);
    free(line);
    return code;
  }
}

/* --permissions: this program again as `--permissions-own`, answering for itself. */
static int permissions_disclaimed(int count, char **arguments) {
  char real[PATH_MAX];
  if (!own_path(real)) {
    return 127;
  } else {
    char **command = calloc((size_t)count + 3, sizeof(char *));
    if (command == NULL) {
      fprintf(stderr, "Harness: out of memory\n");
      return 1;
    } else {
      command[0] = real;
      command[1] = "--permissions-own";
      memcpy(command + 2, arguments, (size_t)count * sizeof(char *));
      int code = spawn_and_wait(command, 1);
      free(command);
      return code;
    }
  }
}

/* --swap: two directories exchanged in one step. */
static int swap(const char *a, const char *b) {
  if (renamex_np(a, b, RENAME_SWAP) != 0) {
    fprintf(stderr, "Harness: swapping %s and %s: %s\n", a, b, strerror(errno));
    return 1;
  } else {
    return 0;
  }
}

int main(int argc, char **argv) {
  if (argc >= 2 && strcmp(argv[1], "--launch") == 0) {
    if (argc < 3) {
      fprintf(stderr, "usage: Harness --launch <command> [argument...]\n");
      return 2;
    } else {
      return launch(argv + 2);
    }
  } else if (argc >= 2 && strcmp(argv[1], "--swap") == 0) {
    if (argc != 4) {
      fprintf(stderr, "usage: Harness --swap <directory> <directory>\n");
      return 2;
    } else {
      return swap(argv[2], argv[3]);
    }
  } else if (argc >= 2 && strcmp(argv[1], "--permissions") == 0) {
    return permissions_disclaimed(argc - 2, argv + 2);
  } else if (argc >= 2 && strcmp(argv[1], "--permissions-own") == 0) {
    return permissions(argc - 2, argv + 2);
  } else {
    return window(argv);
  }
}
