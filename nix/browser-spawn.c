/*
 * harness-browser-spawn: runs the browser so that it answers for itself to macOS's privacy checks
 * (TCC). A process the hub starts is, for macOS, the responsibility of the app that started the hub
 * (a launcher, a terminal): a page asking for the camera made macOS look for a camera usage
 * description in that app's Info.plist, and kill the browser when there was none. Spawned with the
 * responsibility disclaimed, the browser is its own responsible process: macOS asks for its own
 * name and keeps the answer with its signature.
 *
 *   harness-browser-spawn <program> [args...]   runs it, its descriptors (the protocol's pipe on 3
 *                                               and 4) inherited; forwards SIGTERM, SIGINT and SIGHUP;
 *                                               exits with its code, or dies by its signal.
 *   harness-browser-spawn --responsible <pid>   prints the process responsible for <pid> (a test).
 *
 * The disclaim is a private but stable symbol of libSystem (LLDB, Chromium, Qt Creator use it),
 * looked up at run time: without it, nothing is run and the reason is told.
 */

#include <dlfcn.h>
#include <errno.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static pid_t child = 0;

static void forward(int sig) {
  if (child > 0) {
    kill(child, sig);
  } else {
    /* not started yet: nothing to forward to */
  }
}

static int responsible(const char *argument) {
  pid_t (*of)(pid_t) = (pid_t (*)(pid_t))dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
  if (of == NULL) {
    fprintf(stderr, "harness-browser-spawn: responsibility_get_pid_responsible_for_pid is not in this system\n");
    return 1;
  } else {
    printf("%d\n", (int)of((pid_t)atoi(argument)));
    return 0;
  }
}

int main(int argc, char **argv) {
  if (argc == 3 && strcmp(argv[1], "--responsible") == 0) {
    return responsible(argv[2]);
  } else if (argc < 2) {
    fprintf(stderr, "usage: harness-browser-spawn <program> [args...] | --responsible <pid>\n");
    return 2;
  } else {
    int (*disclaim)(posix_spawnattr_t *, int) = (int (*)(posix_spawnattr_t *, int))dlsym(RTLD_DEFAULT, "responsibility_spawnattrs_setdisclaim");
    posix_spawnattr_t attributes;
    sigset_t none;
    int failed;

    if (disclaim == NULL) {
      fprintf(stderr, "harness-browser-spawn: responsibility_spawnattrs_setdisclaim is not in this system: the browser would answer to the app that started harness\n");
      return 1;
    } else if ((failed = posix_spawnattr_init(&attributes)) != 0) {
      fprintf(stderr, "harness-browser-spawn: posix_spawnattr_init: %s\n", strerror(failed));
      return 1;
    } else if ((failed = disclaim(&attributes, 1)) != 0) {
      fprintf(stderr, "harness-browser-spawn: disclaiming the responsibility: %s\n", strerror(failed));
      return 1;
    } else {
      /* the browser starts with no signal blocked; the forwarded ones are handled here */
      sigemptyset(&none);
      posix_spawnattr_setsigmask(&attributes, &none);
      posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETSIGMASK);
      signal(SIGTERM, forward);
      signal(SIGINT, forward);
      signal(SIGHUP, forward);

      if ((failed = posix_spawn(&child, argv[1], NULL, &attributes, argv + 1, environ)) != 0) {
        fprintf(stderr, "harness-browser-spawn: %s: %s\n", argv[1], strerror(failed));
        return 127;
      } else {
        int status = 0;
        while (waitpid(child, &status, 0) < 0) {
          if (errno != EINTR) {
            fprintf(stderr, "harness-browser-spawn: waitpid: %s\n", strerror(errno));
            return 1;
          } else {
            /* a forwarded signal interrupted the wait: wait on */
          }
        }
        if (WIFEXITED(status)) {
          return WEXITSTATUS(status);
        } else if (WIFSIGNALED(status)) {
          /* the browser's death, told as its own */
          signal(WTERMSIG(status), SIG_DFL);
          raise(WTERMSIG(status));
          return 128 + WTERMSIG(status);
        } else {
          return 1;
        }
      }
    }
  }
}
