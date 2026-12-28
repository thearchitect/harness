# The PATH nixpkgs' kitty wrapper adds, for Harness (harness.m), which runs the wrapped kitty itself:
# makeBinaryWrapper keeps its own invocation in the binary it makes
#
#   makeCWrapper '<…>/.kitty-wrapped' \
#       --inherit-argv0 \
#       --suffix 'PATH' ':' '<…>'
#   # (Use `nix-shell -p makeBinaryWrapper` …
#
# and the build takes exactly that: the expected wrapped program, one `--suffix PATH :` and
# `--inherit-argv0` (Harness passes its argv[0] on). Anything else — another variable, a flag,
# another form — fails the build: the wrapper changed, and Harness would run kitty without it.
#
#   python3 kitty-path.py <kitty's wrapper> <the program it wraps> <out kitty-path.h>
import json
import shlex
import sys

wrapper, wrapped, target = sys.argv[1:4]


def changed(why):
    sys.exit(f"kitty's wrapper changed ({why}): look again at nix/macos-app/kitty-path.py and harness.m")


with open(wrapper, "rb") as file:
    binary = file.read().decode("latin-1")

start = binary.find("makeCWrapper ")
end = binary.find("\n# (Use", start)
if start < 0 or end < 0:
    changed("no makeCWrapper invocation in it")
else:
    words = shlex.split(binary[start:end].replace("\\\n", " "))

if words[:2] != ["makeCWrapper", wrapped]:
    changed(f"it wraps {words[1:2]}, not {wrapped}")
else:
    rest = words[2:]

suffix = None
index = 0
while index < len(rest):
    if rest[index] == "--inherit-argv0":
        index += 1
    elif rest[index : index + 3] == ["--suffix", "PATH", ":"] and index + 3 < len(rest) and suffix is None:
        suffix = rest[index + 3]
        index += 4
    else:
        changed(f"{rest[index]!r} among its arguments")

if suffix is None:
    changed("no --suffix PATH")
else:
    with open(target, "w") as file:
        file.write(f"#define KITTY_PATH_SUFFIX {json.dumps(suffix)}\n")
