# git review

`git review` shows a range of commits of the current branch as **staged** changes in the working
copy itself; your own edits stay **unstaged** on top. You read the change in your editor or IDE
as a diff against its base, fix what you find in place, commit your fixes on top of the branch
without leaving the review, and return to the branch when done. Nothing in the repository moves:
no branch is made, no commit rewritten.

It comes with harness (`git-review` on PATH: git runs it as `git review`), with its manual page
(`git review --help`), completions for bash, zsh and fish, and a skill that tells the models how
to work with it.

## A review

```bash
git switch feature/x          # the branch to review; the working copy clean
git review start              # the whole branch, as in its pull request
git diff --cached             # the change under review (your IDE: the staged changes)
# … edit files: your edits are unstaged
git review commit -m "Fix …"  # your edits as a commit on top; the review goes on
git review end                # back on feature/x with what is left of your edits
```

- `git review start` without a base takes the merge-base with the **default branch of the
  branch's remote** (its upstream's remote, else `origin`, else the only one), fetched first;
  offline the local `<remote>/HEAD`. `git review start <base>` takes any ancestor: `HEAD~3`, a
  commit, another branch to review only what is on top of it.
- `git review commit [<git commit options>] [-- <path>…]` commits all your edits, new files too,
  or only the paths given, with git commit itself (hooks, editor, signing as configured). The
  review goes on at the branch's new tip, your commit among the staged changes. A commit git
  refuses leaves the review as it was.
- `git review status` shows the branch and the commits under review.

## While reviewing

- Commit with `git review commit`, never `git commit`; do not stash, switch branches or stage
  (`git add`): the staged changes are the review.
- Discard an edit of yours with `git restore <file>` (back to the reviewed version).
- GoLand: Settings → Version Control → Git → Enable staging area, to see staged and unstaged
  changes apart.

## When something goes wrong

Every command records what it is about to do before it does it. `git review end` finishes or
undoes a `start` that stopped anywhere; any git review command settles a `commit` a crash
interrupted (the branch tells whether the commit was made). A command that cannot decide refuses,
names what happened (a commit made with plain `git commit`, a stash, the branch moved) and the
commands that fix it. `git review forget` drops the review's state after recovering by hand.

`git review help` is the full reference; `git review selftest` runs its tests.
