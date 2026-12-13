# git-review — review a range of commits of the current branch in the working copy itself;
# see `git review help`. The tests are at the end of this file: `git review selftest`
# (tests/git-review.test.ts runs them). Wrapped by writeShellApplication (nix/package.nix):
# strict mode and PATH come from there.

self=$(realpath "${BASH_SOURCE[0]}")

usage() {
	cat <<EOF
git review — review a range of commits of the current branch in the working copy itself.

The commits under review show up as STAGED changes; your own edits on top of them
stay UNSTAGED. 'git review commit' makes your edits a commit on top of the branch
while the review goes on; 'git review end' returns to the branch with whatever of
your edits is left, to be committed the usual way.

Usage:
  git review start [<base>]   Show <base>..<branch tip> as staged changes.
                              <base> is any commit-ish that is an ancestor of the branch:
                                (none)               merge-base with the default branch of
                                                     the branch's remote (its upstream's, else
                                                     origin, else the only one) — the whole
                                                     branch, as in its pull request (fetched
                                                     first; offline the local <remote>/HEAD)
                                HEAD~3               the last three commits
                                227f740f5            everything after that commit
                                origin/feature/X     only what is on top of another branch
  git review commit [<git commit options>] [-- <path>...]
                              Commit your edits on top of the branch — all of them, new
                              files too, or only the paths given — with git commit itself
                              (hooks, editor, signing as configured), and go on reviewing
                              <base>..<the new commit>. A commit git refuses leaves the
                              review as it was. Not with: --amend, -a, -i, -o, -p,
                              --interactive, --pathspec-from-file (the paths come after --).
  git review end              Return to the branch; only your edits remain, unstaged.
                              Safe to run again: after any failure or interruption it
                              finishes the job, or stops and says what to do.
  git review status           Show the branch and the commits under review.
  git review forget           Drop the review state without touching HEAD, the index or
                              files — after recovering by hand, as 'git review end' advises.
  git review skill            The guide for an agent working with git review (Markdown).
  git review selftest         Run the tests at the end of this file in a temporary directory.
  git review help             This text (git review --help: its manual page).

Flow:
  git switch <branch>         # any branch; the working copy must be clean
  git review start [<base>]   # read the staged diff, edit files (edits are unstaged)
  git review commit -m "..."  # as often as needed: your edits on top, the review goes on
  git review end              # back on <branch> with what is left of your edits

How it works (no branch is made, no commit is rewritten):
  start   records <base>, the branch tip, the branch and the top stash in the state
          file \$(git rev-parse --git-path git-review) first, then detaches HEAD at the
          tip and runs 'git reset --soft <base>': HEAD = <base>, index and files = tip,
          so the diff is staged. If a step fails, it rolls back to the branch as it was.
  commit  records that a commit is under way, puts HEAD back on the branch (its tip:
          no file changes), stages your edits on the tip, runs git commit, and enters
          the review again at the branch's new tip. Every later git review command
          first settles a commit a crash interrupted: the branch tells whether it
          was made.
  end     decides by the facts, so it resumes wherever a previous run stopped:
          HEAD at <base> or detached at the tip -> 'git reset --mixed <tip>' (the index
          becomes the tip: every edit of yours is unstaged), 'git switch <branch>',
          then the state file is removed. It refuses, naming the commands that fix it,
          when the branch moved, a commit or a stash was made, or HEAD went elsewhere.

Rules during a review:
  - commit with 'git review commit', never 'git commit'; do not stash or switch
    branches; if you did, 'git review end' tells how to undo it;
  - discard your own edit with 'git restore <file>' (back to the reviewed version);
    an IDE "rollback to HEAD" reverts the file to <base> instead;
  - do not stage (git add): the staged changes are the review;
  - GoLand: enable Settings → Version Control → Git → Enable staging area to see
    staged and unstaged changes apart.

Source of this script, with its tests at the end (read it for the exact logic):
  $self
EOF
}

skill() {
	cat <<'EOF'
---
name: git-review
description: Review a branch or a range of commits in the working copy with git review — the reviewed changes staged, your fixes unstaged and committed on top with `git review commit`. Read when the operator asks to review a branch, commits or a pull request locally, or a repository is in a review (`git review status`).
---

# git review

`git review` shows a range of commits of the current branch as **staged** changes in the
working copy itself; your own edits stay **unstaged** on top. Nothing in the repository
moves while it runs: no branch is made, no commit rewritten. `git review help` is the
reference.

## Start

The working copy must be clean and on the branch to review.

- `git review start` — the whole branch, as in its pull request: from its merge-base with
  the default branch of its remote (fetched first).
- `git review start <base>` — everything after `<base>`: `HEAD~3`, a commit, another
  branch (`origin/feature/x`) to review only what is on top of it.
- `git review status` — whether a review is going on, its branch and its commits.

## Read

- `git diff --cached` (with `--stat` first for a big one) — the changes under review;
  `git log --oneline <base>..<tip>` (the range `git review status` prints) — the commits.
- `git diff` — your own edits, apart from the review.

## Fix

Edit files as usual: your edits are unstaged. Commit them on top of the branch without
leaving the review:

- `git review commit -m "<message>"` — all your edits, new files too;
- `git review commit -m "<message>" -- <path>…` — only those paths; the rest stays unstaged.

git commit itself runs it: hooks, signing, the project's rules for messages apply. The
review goes on at the branch's new tip: your commit is among the staged changes now and in
`git review status`. A commit git refuses (a hook, an empty message) leaves the review as it
was: fix the cause, commit again.

## Rules during a review

- Never `git commit`, `git stash`, `git switch`/`checkout` of a branch, `git add`,
  `git restore --staged` or `git reset`: the staged changes are the review.
- Discard an edit of yours with `git restore <file>` (back to the reviewed version).
- A git review command that refuses says why and names the commands that fix it: run
  them, then the git review command again. A crash in the middle of `start`, `commit` or
  `end` is settled by the next git review command.
- `git review end` returns the working copy to the branch with what is left of your edits,
  unstaged. Leave the review only when the operator asks for it, or the work it was for is
  done and the operator agreed.
EOF
}

die() {
	echo "git review: $*" >&2
	exit 1
}

warn() {
	echo "git review: $*" >&2
}

short() {
	git rev-parse --short "$1"
}

# Test seam for `git review selftest`: GIT_REVIEW_FAULT=<step> makes the step fail,
# GIT_REVIEW_CRASH=<step> ends the run right before it, as if it were killed.
checkpoint() {
	if [ "${GIT_REVIEW_CRASH:-}" = "$1" ]; then
		echo "git review: injected crash before $1" >&2
		exit 99
	elif [ "${GIT_REVIEW_FAULT:-}" = "$1" ]; then
		echo "git review: injected fault at $1" >&2
		return 1
	else
		return 0
	fi
}

state_path() {
	git rev-parse --path-format=absolute --git-path git-review || die "not a git repository"
}

# Sets the caller's base, tip, branch, stash_top and phase (reviewing, committing) from the state file.
read_state() {
	if [ -e "$1" ]; then
		{
			IFS= read -r base && IFS= read -r tip && IFS= read -r branch && IFS= read -r stash_top && IFS= read -r phase
		} <"$1" || die "the review state $1 is unreadable: recover by hand, then git review forget"
	else
		die "no review in progress"
	fi
}

# Atomic: the state is either absent or complete.
write_state() {
	local state=$1
	shift

	if printf '%s\n' "$@" >"$state.tmp" && mv -f "$state.tmp" "$state"; then
		return 0
	else
		rm -f "$state.tmp"
		return 1
	fi
}

stash_top_now() {
	git rev-parse -q --verify refs/stash || echo -
}

# The base of a whole branch: its merge-base with the default branch of its remote —
# the branch's upstream remote, else origin, else the only remote. Fetched first;
# offline, the local <remote>/HEAD.
default_base() {
	local name=$1 remote remotes count line default=""

	remote=$(git config --get "branch.$name.remote" || true)
	remotes=$(git remote)
	count=$(printf '%s' "$remotes" | grep -c . || true)
	if [ -n "$remote" ] && [ "$remote" != . ]; then
		: # the branch's upstream remote
	elif printf '%s\n' "$remotes" | grep -qx origin; then
		remote=origin
	elif [ "$count" -eq 1 ]; then
		remote=$remotes
	else
		die "no remote to take the default branch from: name the base, git review start <base>"
	fi

	if line=$(git ls-remote --symref "$remote" HEAD 2>/dev/null | grep '^ref:'); then
		default=${line#ref: refs/heads/}
		default=${default%%$'\t'*}
		if git fetch --quiet "$remote" "$default"; then
			: # <remote>/<default> is current
		else
			warn "git fetch $remote $default failed: the base is computed from the local $remote/$default"
		fi
	elif default=$(git symbolic-ref -q --short "refs/remotes/$remote/HEAD"); then
		default=${default#"$remote"/}
		warn "$remote is not reachable: the base is computed from the local $remote/HEAD ($remote/$default)"
	else
		die "the default branch of $remote is unknown (it cannot be reached, and $remote/HEAD is not set): name the base, git review start <base>"
	fi

	git merge-base "refs/remotes/$remote/$default" HEAD || die "cannot compute the base from $remote/$default: name it, git review start <base>"
}

cmd_start() {
	local state branch name tip base stash_top

	if [ $# -gt 1 ]; then
		die "usage: git review start [<base>]"
	else
		state=$(state_path)
	fi

	if [ -e "$state" ]; then
		die "a review is already in progress: git review status, then git review end"
	elif [ -n "$(git status --porcelain)" ]; then
		die "the working copy is not clean: commit or stash first"
	elif ! branch=$(git symbolic-ref -q HEAD); then
		die "not on a branch (detached HEAD): git switch <branch> first"
	elif ! tip=$(git rev-parse -q --verify HEAD); then
		die "the branch has no commits"
	else
		name=${branch#refs/heads/}
		stash_top=$(stash_top_now)
	fi

	if [ $# -eq 1 ]; then
		base=$(git rev-parse -q --verify "$1^{commit}") || die "not a commit: $1"
	else
		base=$(default_base "$name")
	fi

	if [ "$base" = "$tip" ]; then
		die "nothing to review: $(short "$base") is the tip of $name"
	elif ! git merge-base --is-ancestor "$base" "$tip"; then
		die "$(short "$base") is not an ancestor of $name"
	else
		: # base..tip holds at least one commit
	fi

	# The state comes first: from here on, wherever the run stops, the state is
	# there for 'git review end' to finish or undo it.
	if ! { checkpoint start-state && write_state "$state" "$base" "$tip" "$branch" "$stash_top" reviewing; }; then
		die "could not record the review state: $name is as it was"
	elif ! { checkpoint start-switch && git switch --quiet --detach; } ||
		! { checkpoint start-reset && git reset --quiet --soft "$base"; }; then
		warn "could not start the review: rolling back"
		finish
		die "the review did not start: $name is as it was"
	else
		git status --short
	fi
}

# Puts the review back in place at <tip> — from the branch checked out at it (a commit
# just made, or not), or from a run that stopped on the way — and records it. Each step
# is skipped when done already, so a run that stopped anywhere is finished by the next.
reenter() {
	local state=$1 new_tip=$2 attached

	attached=$(git symbolic-ref -q HEAD || true)
	if [ "$attached" = "$branch" ]; then
		# the index as the tip: the edits not committed stay unstaged
		git reset --quiet --mixed "$new_tip" || die "could not return to the review: remove the cause, then git review status"
		{ checkpoint commit-detach && git switch --quiet --detach; } ||
			die "could not return to the review: remove the cause, then git review status"
	else
		: # detached already
	fi

	if [ "$(git rev-parse HEAD)" = "$new_tip" ]; then
		{ checkpoint commit-reset && git reset --quiet --soft "$base"; } ||
			die "could not return to the review: remove the cause, then git review status"
	else
		: # at the base already
	fi

	{ checkpoint commit-done && write_state "$state" "$base" "$new_tip" "$branch" "$stash_top" reviewing; } ||
		die "could not record the review state: remove the cause, then git review status"
	tip=$new_tip
	phase=reviewing
}

# A commit a crash interrupted (the state says committing): the branch tells whether it
# was made — at the tip still: not made; one commit on top of the tip: made. The review
# goes on at the branch, either way.
settle() {
	local state=$1 current head

	if [ "$phase" != committing ]; then
		return 0
	elif ! current=$(git rev-parse -q --verify "$branch"); then
		die "branch ${branch#refs/heads/} is gone; it was at $(short "$tip"): recreate it with git branch ${branch#refs/heads/} $(short "$tip"), then git review status"
	elif [ "$current" != "$tip" ] && { [ "$(git rev-list --count "$tip..$current")" != 1 ] || [ "$(git rev-parse "$current^")" != "$tip" ]; }; then
		die "branch ${branch#refs/heads/} moved during a commit of the review: $(short "$tip") -> $(short "$current"), not one commit on top. Carry your edits over by hand, then git review forget"
	else
		head=$(git rev-parse HEAD)
		if [ "$(git symbolic-ref -q HEAD || true)" = "$branch" ] || [ "$head" = "$current" ] || [ "$head" = "$base" ]; then
			warn "an interrupted commit: $([ "$current" = "$tip" ] && echo "not made" || echo "made, $(short "$current")"); the review goes on"
			reenter "$state" "$current"
		else
			die "HEAD is at $(short "$head"), neither the base nor the branch: go back with git switch --detach $(short "$base"), then git review status"
		fi
	fi
}

# The checks of a review in place: HEAD detached at the base, the branch at the tip, no new stash.
in_place() {
	local current

	if [ -n "$(git symbolic-ref -q HEAD || true)" ] || [ "$(git rev-parse HEAD)" != "$base" ]; then
		die "the review is not in its place (HEAD is not detached at the base $(short "$base")): git review end sorts it out"
	elif ! current=$(git rev-parse -q --verify "$branch") || [ "$current" != "$tip" ]; then
		die "branch ${branch#refs/heads/} moved during the review: git review end tells what to do"
	elif [ "$(stash_top_now)" != "$stash_top" ]; then
		die "a stash was made during the review: git stash pop, then git review commit again"
	else
		return 0
	fi
}

# An option git review commit does not pass to git commit: its message; nothing for one it passes.
refused_option() {
	local option=$1 letters

	case "$option" in
		--amend | --all | --include | --only | --patch | --interactive | --pathspec-from-file | --pathspec-from-file=* | --pathspec-file-nul)
			echo "$option"
			;;
		--*) ;;
		-?*)
			# short options, maybe together (-am): those before one that takes a value
			letters=${option#-}
			while [ -n "$letters" ]; do
				case "${letters:0:1}" in
					a | i | o | p)
						echo "-${letters:0:1}"
						return 0
						;;
					m | F | c | C | t | S) return 0 ;;
					*) letters=${letters:1} ;;
				esac
			done
			;;
		*) ;;
	esac
}

cmd_commit() {
	local state base tip branch stash_top phase arg refused value_next=0
	local -a options=() paths=()

	state=$(state_path)
	read_state "$state"
	settle "$state"

	while [ $# -gt 0 ]; do
		arg=$1
		shift
		if [ "$arg" = -- ] && [ "$value_next" = 0 ]; then
			paths=("$@")
			break
		elif [ "$value_next" = 1 ]; then
			value_next=0
		elif refused=$(refused_option "$arg") && [ -n "$refused" ]; then
			die "not with git review commit: $refused (git review help)"
		else
			case "$arg" in
				-m | -F | -c | -C | -t | --author | --date | --cleanup | --template | --fixup | --squash | --trailer | --file | --message | --reuse-message | --reedit-message) value_next=1 ;;
				*) ;;
			esac
		fi
		options+=("$arg")
	done

	in_place
	if [ ${#paths[@]} -eq 0 ]; then
		paths=(:/)
	else
		: # only these
	fi
	if git diff --quiet -- "${paths[@]}" && [ -z "$(git ls-files --others --exclude-standard -- "${paths[@]}")" ]; then
		die "nothing of your own to commit$([ "${paths[0]}" = :/ ] || echo " in ${paths[*]}")"
	else
		: # edits to commit
	fi

	# The state comes first: wherever the run stops, the next git review command settles it.
	{ checkpoint commit-state && write_state "$state" "$base" "$tip" "$branch" "$stash_top" committing; } ||
		die "could not record the commit in the review state: the review is as it was"
	phase=committing

	# HEAD back on the branch (at the tip: no file changes), the edits staged on the tip
	if ! { checkpoint commit-attach && git symbolic-ref HEAD "$branch"; } ||
		! { checkpoint commit-stage && git reset --quiet --mixed "$tip" && git add --all -- "${paths[@]}"; }; then
		warn "could not prepare the commit: the review goes back as it was"
		reenter "$state" "$tip"
		die "the commit did not happen: the review is as it was"
	elif ! { checkpoint commit-run && git commit "${options[@]}"; }; then
		warn "git commit did not commit: the review goes back as it was"
		reenter "$state" "$tip"
		die "the commit did not happen: the review is as it was, your edits unstaged"
	else
		reenter "$state" "$(git rev-parse HEAD)"
		git status --short
	fi
}

# Returns from any point of a review to the branch, leaving only the operator's
# edits, unstaged; idempotent. Refuses, naming the fix, where it cannot decide.
finish() {
	local state base tip branch stash_top phase name head attached current

	state=$(state_path)
	read_state "$state"
	settle "$state"
	name=${branch#refs/heads/}
	head=$(git rev-parse HEAD)
	attached=$(git symbolic-ref -q HEAD || true)

	if [ "$attached" = "$branch" ]; then
		: # on the branch already: start stopped before detaching, or end after switching back
	elif [ -n "$attached" ]; then
		die "HEAD is on branch ${attached#refs/heads/}, not in the review of $name: go back with git switch --detach $(short "$base") (your changes come along), then git review end"
	elif ! current=$(git rev-parse -q --verify "$branch"); then
		die "branch $name is gone; it was at $(short "$tip"): recreate it with git branch $name $(short "$tip"), then git review end"
	elif [ "$current" != "$tip" ]; then
		die "branch $name moved during the review: $(short "$tip") -> $(short "$current"); your edits are relative to $(short "$tip"). Carry them over by hand: git reset --mixed $(short "$tip") && git stash push --include-untracked && git switch $name && git stash pop, then git review forget"
	elif [ "$(stash_top_now)" != "$stash_top" ]; then
		die "a stash was made during the review: git stash pop, then git review end"
	elif [ "$head" = "$base" ] || [ "$head" = "$tip" ]; then
		{ checkpoint end-reset && git reset --quiet --mixed "$tip"; } ||
			die "could not move HEAD to $(short "$tip"): remove the cause, then git review end again"
		{ checkpoint end-switch && git switch --quiet "$name"; } ||
			die "could not switch to $name: remove the cause, then git review end again"
	elif git merge-base --is-ancestor "$base" "$head"; then
		die "HEAD moved from the base $(short "$base") to $(short "$head") — a commit during the review? Undo it, keeping its changes: git reset --soft $(short "$base"), then git review end (and git review commit next time)"
	else
		die "HEAD is at $(short "$head"), neither the base $(short "$base") nor the tip $(short "$tip") of $name: go back with git switch --detach $(short "$base"), then git review end; or recover by hand, then git review forget"
	fi

	{ checkpoint end-state && rm -f "$state"; } ||
		die "could not remove the review state $state: remove the cause, then git review end again"
}

cmd_end() {
	if [ $# -gt 0 ]; then
		die "usage: git review end"
	else
		finish
		git status --short
	fi
}

cmd_forget() {
	local state

	if [ $# -gt 0 ]; then
		die "usage: git review forget"
	else
		state=$(state_path)
	fi

	if [ -e "$state" ]; then
		rm -f "$state"
		echo "review state dropped; HEAD, the index and files are untouched"
	else
		die "no review in progress"
	fi
}

cmd_status() {
	local state base tip branch stash_top phase

	if [ $# -gt 0 ]; then
		die "usage: git review status"
	else
		state=$(state_path)
	fi

	if [ -e "$state" ]; then
		read_state "$state"
		settle "$state"
		echo "reviewing ${branch#refs/heads/}: $(short "$base")..$(short "$tip")"
		git log --oneline "$base..$tip"
	else
		echo "no review in progress"
	fi
}

main() {
	local command=${1:-}

	if [ $# -gt 0 ]; then
		shift
	else
		: # no command: the usage below
	fi

	case "$command" in
		start) cmd_start "$@" ;;
		commit) cmd_commit "$@" ;;
		end) cmd_end "$@" ;;
		forget) cmd_forget "$@" ;;
		status) cmd_status "$@" ;;
		skill) skill ;;
		selftest) selftest ;;
		__selftest_case) selftest_case "$@" ;;
		help | -h | --help) usage ;;
		*)
			echo "git review: unknown command: ${command:-<none>}" >&2
			usage >&2
			exit 2
			;;
	esac
}

################################################################################
#### Tests: git review selftest
####
#### Every test_* function is one requirement, run in its own process (errexit
#### applies) and its own directory, with git isolated from the machine: no global
#### or system config (so no commit signing), a fixed identity, no repository
#### above the directory. `origin` is a local bare repository: no network.

selftest() {
	local case_name log failed=0 total=0 line index
	local -a cases=() pids=()

	# global: the EXIT trap runs after this function's locals are gone
	selftest_root=$(mktemp -d "${TMPDIR:-/tmp}/git-review-selftest.XXXXXX")
	trap 'rm -rf "$selftest_root"' EXIT

	while read -r _ _ case_name; do
		if [[ $case_name == test_* ]]; then
			cases+=("$case_name")
		else
			: # not a test
		fi
	done < <(declare -F)

	# the cases at once (each its own directory and process), their reports in their order
	for case_name in "${cases[@]}"; do
		mkdir "$selftest_root/$case_name"
		(cd "$selftest_root/$case_name" && "$BASH" -o errexit -o nounset -o pipefail "$self" __selftest_case "$case_name") >"$selftest_root/$case_name.log" 2>&1 &
		pids+=("$!")
	done

	for index in "${!cases[@]}"; do
		case_name=${cases[$index]}
		total=$((total + 1))
		log="$selftest_root/$case_name.log"

		if wait "${pids[$index]}"; then
			echo "ok    $case_name"
		else
			failed=$((failed + 1))
			echo "FAIL  $case_name"
			while IFS= read -r line; do
				echo "      $line"
			done <"$log"
		fi
	done

	echo "$((total - failed))/$total passed"
	if [ "$failed" -eq 0 ]; then
		return 0
	else
		return 1
	fi
}

selftest_case() {
	export HOME="$PWD/home"
	export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CEILING_DIRECTORIES="$PWD"
	export GIT_AUTHOR_NAME=selftest GIT_AUTHOR_EMAIL=selftest@review GIT_COMMITTER_NAME=selftest GIT_COMMITTER_EMAIL=selftest@review
	export GIT_EDITOR=false
	unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_REVIEW_FAULT GIT_REVIEW_CRASH
	mkdir "$HOME"

	case "${1:-}" in
		test_*) "$1" ;;
		*) die "not a test case: ${1:-<none>}" ;;
	esac
}

#### Helpers

# git review itself, as installed
rv() {
	"$BASH" -o errexit -o nounset -o pipefail "$self" "$@"
}

# rv that may fail: sets out (stdout and stderr) and code
attempt() {
	out=$(rv "$@" 2>&1) && code=0 || code=$?
}

# attempt with one environment variable, NAME=value
attempt_with() {
	local assignment=$1
	shift
	out=$(export "${assignment?}" && rv "$@" 2>&1) && code=0 || code=$?
}

fail() {
	echo "FAIL: $*"
	exit 1
}

expect() {
	if [ "$2" = "$3" ]; then
		:
	else
		fail "$1"$'\n'"  expected: [$2]"$'\n'"  actual:   [$3]"
	fi
}

expect_in() {
	case "$3" in
		*"$2"*) : ;;
		*) fail "$1: no [$2] in"$'\n'"$3" ;;
	esac
}

status_lines() {
	git status --porcelain --untracked-files=all | LC_ALL=C sort
}

# Everything a refused or rolled-back command must leave as it was
snapshot() {
	git symbolic-ref -q HEAD || git rev-parse HEAD
	git status --porcelain=v2 --branch --untracked-files=all
	git for-each-ref --format='%(refname) %(objectname)'
	rv status
}

# origin (bare; main: base, its HEAD) and its clone work, on feature: two commits that
# modify edit.txt, add new.txt and delete old.txt. cwd = work; BASE = main, TIP = feature.
fixture() {
	git init -q --bare -b main origin.git
	git init -q -b main work
	cd work
	git remote add origin "$PWD/../origin.git"

	mkdir sub
	printf 'keep\n' >keep.txt
	printf 'gone\n' >gone.txt
	printf 'edit\n' >edit.txt
	printf 'old\n' >old.txt
	printf 'sub\n' >sub/file.txt
	git add -A
	git commit -q -m base
	git push -q origin main

	git switch -q -c feature
	printf 'edit 1\n' >>edit.txt
	printf 'new\n' >new.txt
	git rm -q old.txt
	git add -A
	git commit -q -m 'feature 1'
	printf 'edit 2\n' >>edit.txt
	git commit -q -am 'feature 2'

	BASE=$(git rev-parse main)
	TIP=$(git rev-parse feature)
}

REVIEWED=$'A  new.txt\nD  old.txt\nM  edit.txt'

# The working copy in a review with the own edits on top, not committed
IN_REVIEW=$' D gone.txt\n M keep.txt\n?? mine.txt\nA  new.txt\nD  old.txt\nMM edit.txt'

# The working copy in a review after every own edit was committed on top
COMMITTED=$'A  mine.txt\nA  new.txt\nD  gone.txt\nD  old.txt\nM  edit.txt\nM  keep.txt'

# The operator's edits during a review: one modifies a reviewed file
own_edits() {
	printf 'own\n' >>keep.txt
	printf 'own\n' >>edit.txt
	printf 'mine\n' >mine.txt
	rm gone.txt
}

# The outcome of a review: on feature at its tip, no review state, only the own edits, unstaged
expect_finished() {
	expect "HEAD is the branch" refs/heads/feature "$(git symbolic-ref -q HEAD)"
	expect "the branch did not move" "$TIP" "$(git rev-parse HEAD)"
	expect "only the own edits remain, unstaged" $' D gone.txt\n M edit.txt\n M keep.txt\n?? mine.txt' "$(status_lines)"
	expect "edit.txt differs from the tip by the own line only" $'1\t0\tedit.txt' "$(git diff --numstat -- edit.txt)"
	expect "no review state" "no review in progress" "$(rv status)"
}

# A commit of the own edits made on top of the tip; the review goes on at it
expect_committed() {
	local made
	made=$(git rev-parse feature)
	expect "one commit on top of the tip" "$TIP" "$(git rev-parse "$made^")"
	expect "HEAD is the base, detached" "$BASE" "$(git rev-parse HEAD)"
	expect "every own edit is in the review now" "$COMMITTED" "$(status_lines)"
	expect_in "the review goes on at the new commit" "reviewing feature: $(git rev-parse --short "$BASE")..$(git rev-parse --short "$made")" "$(rv status)"
}

# The review as before a commit: the tip as it was, the own edits unstaged
expect_not_committed() {
	expect "the branch did not move" "$TIP" "$(git rev-parse feature)"
	expect "HEAD is the base, detached" "$BASE" "$(git rev-parse HEAD)"
	expect "the own edits are unstaged on top" "$IN_REVIEW" "$(status_lines)"
	expect_in "the review as it was" "reviewing feature: $(git rev-parse --short "$BASE")..$(git rev-parse --short "$TIP")" "$(rv status)"
}

discard_edits() {
	git reset -q --hard
	git clean -fdq
}

# A refused command changes nothing: refuse <label> <message part> <git review args…>
refuse() {
	local label=$1 message=$2 before
	shift 2

	before=$(snapshot)
	attempt "$@"
	expect "$label: exit code" 1 "$code"
	expect_in "$label: message" "$message" "$out"
	expect "$label: nothing changed" "$before" "$(snapshot)"
}

#### Requirements

test_01_review_cycle_keeps_only_own_edits() {
	fixture

	cd sub
	rv start main
	cd ..
	expect "HEAD is the base, detached" "$BASE" "$(git rev-parse HEAD)"
	expect "no branch during the review" "" "$(git symbolic-ref -q HEAD || true)"
	expect "the reviewed commits are staged" "$REVIEWED" "$(status_lines)"
	expect "files are the tip's" "new" "$(<new.txt)"

	own_edits
	expect "own edits are unstaged on top" "$IN_REVIEW" "$(status_lines)"

	rv end
	expect_finished
}

test_02_default_base_is_the_remotes_default_branch() {
	local stale
	fixture

	# origin's default branch is trunk, ahead of main; feature is rebased onto it: only on
	# trunk (fetched now) is m2 no part of the review
	git switch -q -c trunk main
	printf 'm2\n' >m2.txt
	git add m2.txt
	git commit -q -m m2
	git push -q origin trunk
	git -C ../origin.git symbolic-ref HEAD refs/heads/trunk
	git switch -q feature
	git rebase -q trunk
	git update-ref -d refs/remotes/origin/trunk
	stale=$(git rev-parse main)

	rv start
	expect "the fetched default branch is the base: m2 is not reviewed" "$REVIEWED" "$(status_lines)"
	rv end

	# the branch's upstream remote, not origin
	git remote rename origin upstream
	git remote add origin "$PWD/../nowhere.git"
	git config branch.feature.remote upstream
	rv start
	expect "the upstream's default branch" "$REVIEWED" "$(status_lines)"
	rv end
	git config --unset branch.feature.remote
	git remote remove origin

	# the only remote
	rv start
	expect "the only remote's default branch" "$REVIEWED" "$(status_lines)"
	rv end

	# offline: a warning, and the base comes from the local upstream/HEAD
	git remote set-url upstream "$PWD/../nowhere.git"
	git update-ref refs/remotes/upstream/trunk "$stale"
	git symbolic-ref refs/remotes/upstream/HEAD refs/remotes/upstream/trunk
	attempt start
	expect "offline start: exit code" 0 "$code"
	expect_in "offline start: warning" "the base is computed from the local upstream/HEAD" "$out"
	expect "offline start: the stale base brings m2 into the review" $'A  m2.txt\n'"$REVIEWED" "$(status_lines)"
	rv end

	# offline, its HEAD unknown: name the base
	git symbolic-ref -d refs/remotes/upstream/HEAD
	refuse "default branch unknown" "name the base, git review start <base>" start
}

test_03_refused_start_changes_nothing() {
	local other
	fixture

	git switch -q -c other main
	printf 'other\n' >other.txt
	git add other.txt
	git commit -q -m other
	other=$(git rev-parse HEAD)
	git switch -q feature

	printf 'dirty\n' >>keep.txt
	refuse "modified file" "not clean" start main
	git checkout -q -- keep.txt

	printf 'new\n' >untracked.txt
	refuse "untracked file" "not clean" start main
	rm untracked.txt

	git switch -q --detach
	refuse "detached HEAD" "not on a branch" start main
	git switch -q feature

	refuse "base not an ancestor" "is not an ancestor of feature" start "$other"
	refuse "empty range" "nothing to review" start HEAD
	refuse "unknown base" "not a commit: nosuch" start nosuch
	refuse "extra argument" "usage: git review start" start main extra

	rv start main
	refuse "review in progress" "already in progress" start main
	rv end

	git remote remove origin
	refuse "no remote" "no remote to take the default branch from" start

	mkdir ../plain
	cd ../plain
	attempt start main
	expect "not a repository: exit code" 1 "$code"
	expect_in "not a repository: message" "not a git repository" "$out"
}

test_04_failed_start_rolls_back() {
	local step before
	fixture

	for step in start-state start-switch start-reset; do
		before=$(snapshot)
		attempt_with "GIT_REVIEW_FAULT=$step" start main
		expect "fault at $step: exit code" 1 "$code"
		expect_in "fault at $step: injected" "injected fault at $step" "$out"
		expect_in "fault at $step: message" "feature is as it was" "$out"
		expect "fault at $step: rolled back" "$before" "$(snapshot)"
	done
}

test_05_end_finishes_any_interrupted_run() {
	local step before
	fixture

	# start killed before any of its steps: git review end restores the branch as it was
	before=$(snapshot)
	attempt_with "GIT_REVIEW_CRASH=start-state" start main
	expect "crash before start-state: exit code" 99 "$code"
	expect "crash before start-state: nothing changed" "$before" "$(snapshot)"
	for step in start-switch start-reset; do
		attempt_with "GIT_REVIEW_CRASH=$step" start main
		expect "crash before $step: exit code" 99 "$code"
		rv end
		expect "crash before $step, then end: as it was" "$before" "$(snapshot)"
	done

	# end killed, or failing, at any of its steps: git review end again finishes it
	for step in end-reset end-switch end-state; do
		rv start main
		own_edits
		attempt_with "GIT_REVIEW_CRASH=$step" end
		expect "crash before $step: exit code" 99 "$code"
		rv end
		expect_finished
		discard_edits

		rv start main
		own_edits
		attempt_with "GIT_REVIEW_FAULT=$step" end
		expect "fault at $step: exit code" 1 "$code"
		expect_in "fault at $step: advice" "git review end again" "$out"
		rv end
		expect_finished
		discard_edits
	done
}

test_06_end_survives_a_held_index_lock() {
	fixture
	rv start main
	own_edits

	: >.git/index.lock
	attempt end
	expect "locked: exit code" 1 "$code"
	expect_in "locked: git names the lock" "index.lock" "$out"

	rm .git/index.lock
	rv end
	expect_finished
}

test_07_commit_during_review_is_undone_as_advised() {
	local before
	fixture
	rv start main
	own_edits
	git add -A
	git commit -q -m stray

	before=$(snapshot)
	attempt end
	expect "commit: exit code" 1 "$code"
	expect_in "commit: advice" "git reset --soft $(git rev-parse --short "$BASE")" "$out"
	expect "commit: nothing changed" "$before" "$(snapshot)"

	git reset -q --soft "$BASE"
	rv end
	expect_finished
}

test_08_stash_during_review_is_popped_as_advised() {
	local before
	local -a stashes
	fixture

	printf 'earlier\n' >>keep.txt
	git stash -q
	rv start main
	own_edits
	git stash -q

	before=$(snapshot)
	attempt end
	expect "stash: exit code" 1 "$code"
	expect_in "stash: advice" "git stash pop" "$out"
	expect "stash: nothing changed" "$before" "$(snapshot)"

	git stash pop -q
	rv end
	expect_finished
	mapfile -t stashes < <(git stash list)
	expect "the stash made before the review stays" 1 "${#stashes[@]}"
}

test_09_branch_moved_during_review_is_refused() {
	local before moved
	fixture
	rv start main
	own_edits

	git worktree add -q ../second feature
	(cd ../second && printf 'x\n' >x.txt && git add x.txt && git commit -q -m moved)
	moved=$(git rev-parse feature)

	before=$(snapshot)
	attempt end
	expect "moved: exit code" 1 "$code"
	expect_in "moved: names the reviewed tip" "$(git rev-parse --short "$TIP")" "$out"
	expect_in "moved: names the new tip" "$(git rev-parse --short "$moved")" "$out"
	expect "moved: nothing changed" "$before" "$(snapshot)"

	# the advised recovery
	git worktree remove ../second
	git reset -q --mixed "$TIP"
	git stash push -q --include-untracked
	git switch -q feature
	git stash pop -q
	rv forget
	expect "recovered: on the moved branch" "$moved" "$(git rev-parse HEAD)"
	expect "recovered: own edits on top" $' D gone.txt\n M edit.txt\n M keep.txt\n?? mine.txt' "$(status_lines)"
	expect "recovered: no review state" "no review in progress" "$(rv status)"
}

test_10_switch_away_during_review_is_refused() {
	local before
	fixture
	rv start main
	own_edits
	git switch -q main

	before=$(snapshot)
	attempt end
	expect "switched: exit code" 1 "$code"
	expect_in "switched: advice" "git switch --detach $(git rev-parse --short "$BASE")" "$out"
	expect "switched: nothing changed" "$before" "$(snapshot)"

	git switch -q --detach "$BASE"
	rv end
	expect_finished
}

test_11_forget_drops_only_the_state() {
	local before
	fixture
	rv start main
	own_edits

	before=$(git rev-parse HEAD; git status --porcelain=v2 --branch --untracked-files=all)
	rv forget
	expect "forget: no review state" "no review in progress" "$(rv status)"
	expect "forget: HEAD, index and files untouched" "$before" "$(git rev-parse HEAD; git status --porcelain=v2 --branch --untracked-files=all)"
}

test_12_commands_and_exit_codes() {
	fixture

	expect "status without a review" "no review in progress" "$(rv status)"
	attempt end
	expect "end without a review: exit code" 1 "$code"
	expect_in "end without a review: message" "no review in progress" "$out"
	attempt forget
	expect "forget without a review: exit code" 1 "$code"
	attempt commit -m x
	expect "commit without a review: exit code" 1 "$code"
	expect_in "commit without a review: message" "no review in progress" "$out"
	attempt end extra
	expect "end with an argument: exit code" 1 "$code"
	expect_in "end with an argument: message" "usage: git review end" "$out"

	rv start main
	attempt status
	expect_in "status names the range" "reviewing feature: $(git rev-parse --short "$BASE")..$(git rev-parse --short "$TIP")" "$out"
	expect_in "status lists the commits" "feature 2" "$out"
	expect_in "status lists the commits" "feature 1" "$out"
	rv end

	attempt help
	expect "help: exit code" 0 "$code"
	expect_in "help: usage" "Usage:" "$out"
	expect_in "help: names its source" "$self" "$out"
	attempt skill
	expect "skill: exit code" 0 "$code"
	expect_in "skill: its name" "name: git-review" "$out"
	attempt
	expect "no command: exit code" 2 "$code"
	expect_in "no command: usage" "Usage:" "$out"
	attempt bogus
	expect "unknown command: exit code" 2 "$code"
	expect_in "unknown command: message" "unknown command: bogus" "$out"
}

test_13_commit_puts_own_edits_on_top_and_the_review_goes_on() {
	fixture
	rv start main
	own_edits

	cd sub
	rv commit -q -m fix
	cd ..
	expect "the commit's message" "fix" "$(git log -1 --format=%s feature)"
	expect_committed

	# again: nothing of one's own left
	refuse "nothing left" "nothing of your own to commit" commit -m again

	rv end
	expect "HEAD is the branch" refs/heads/feature "$(git symbolic-ref -q HEAD)"
	expect "at the new commit" "$(git rev-parse feature)" "$(git rev-parse HEAD)"
	expect "the working copy is clean" "" "$(status_lines)"
}

test_14_commit_takes_only_the_paths_given() {
	local made
	fixture
	rv start main
	own_edits

	rv commit -q -m part -- keep.txt mine.txt
	made=$(git rev-parse feature)
	expect "one commit on top of the tip" "$TIP" "$(git rev-parse "$made^")"
	expect "only those paths in it" $'keep.txt\nmine.txt' "$(git diff --name-only "$TIP" "$made")"
	expect "the rest stays unstaged" $' D gone.txt\nA  mine.txt\nA  new.txt\nD  old.txt\nM  keep.txt\nMM edit.txt' "$(status_lines)"

	rv end
	expect "at the new commit" "$made" "$(git rev-parse HEAD)"
	expect "the rest of the own edits, unstaged" $' D gone.txt\n M edit.txt' "$(status_lines)"
}

test_15_a_commit_git_refuses_leaves_the_review_as_it_was() {
	local before
	fixture
	rv start main
	own_edits

	mkdir ../hooks
	printf '#!/bin/sh\necho "the hook says no" >&2\nexit 1\n' >../hooks/pre-commit
	chmod +x ../hooks/pre-commit
	git config core.hooksPath "$PWD/../hooks"

	before=$(snapshot)
	attempt commit -m fix
	expect "hook: exit code" 1 "$code"
	expect_in "hook: git's own message" "the hook says no" "$out"
	expect_in "hook: the outcome" "the commit did not happen" "$out"
	expect "hook: as it was" "$before" "$(snapshot)"
	expect_not_committed

	attempt commit -m ""
	expect "empty message: exit code" 1 "$code"
	expect "empty message: as it was" "$before" "$(snapshot)"

	# git commit's own options pass: --no-verify skips the hook
	rv commit -q --no-verify -m fix
	expect_committed
}

test_16_commit_refuses_what_it_cannot_do() {
	fixture
	rv start main

	refuse "no own edits" "nothing of your own to commit" commit -m x
	own_edits
	refuse "no own edits in the paths" "nothing of your own to commit in sub" commit -m x -- sub
	refuse "--amend" "not with git review commit: --amend" commit --amend -m x
	refuse "-a" "not with git review commit: -a" commit -a -m x
	refuse "-am" "not with git review commit: -a" commit -am x
	refuse "--only" "not with git review commit: --only" commit --only -m x
	refuse "-p" "not with git review commit: -p" commit -p

	# a message that looks like a refused option is a message
	rv commit -q -m -a
	expect "the message" "-a" "$(git log -1 --format=%s feature)"

	git symbolic-ref HEAD refs/heads/feature
	refuse "not in place" "not in its place" commit -m x
}

test_17_an_interrupted_commit_is_settled_by_the_next_command() {
	local step
	fixture

	# before git commit ran: not made
	for step in commit-state commit-attach commit-stage commit-run; do
		rv start main
		own_edits
		attempt_with "GIT_REVIEW_CRASH=$step" commit -m fix
		expect "crash before $step: exit code" 99 "$code"
		attempt status
		expect "crash before $step, then status: exit code" 0 "$code"
		expect_not_committed
		rv end
		expect_finished
		discard_edits
	done

	# after it: made
	for step in commit-detach commit-reset commit-done; do
		rv start main
		own_edits
		attempt_with "GIT_REVIEW_CRASH=$step" commit -m fix
		expect "crash before $step: exit code" 99 "$code"
		attempt status
		expect "crash before $step, then status: exit code" 0 "$code"
		expect_committed
		rv end
		git reset -q --hard "$TIP"
		git clean -fdq
	done

	# a step that fails: the review back as it was, or the commit made and the review on it
	for step in commit-state commit-attach commit-stage commit-run; do
		rv start main
		own_edits
		attempt_with "GIT_REVIEW_FAULT=$step" commit -m fix
		expect "fault at $step: exit code" 1 "$code"
		expect_not_committed
		rv end
		discard_edits
	done
	for step in commit-detach commit-reset commit-done; do
		rv start main
		own_edits
		attempt_with "GIT_REVIEW_FAULT=$step" commit -m fix
		expect "fault at $step: exit code" 1 "$code"
		expect_in "fault at $step: advice" "git review status" "$out"
		rv status
		expect_committed
		rv end
		git reset -q --hard "$TIP"
		git clean -fdq
	done
}

main "$@"
