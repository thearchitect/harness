# fish completion of git review (nix/git-review/git-review.sh): fish completes `git review …`
# with git-review's completions.

set -l subcommands start commit end status forget skill selftest help

complete -c git-review -n "not __fish_seen_subcommand_from $subcommands" -f -a start -d 'Show a range of commits of the branch as staged changes'
complete -c git-review -n "not __fish_seen_subcommand_from $subcommands" -f -a commit -d 'Commit your edits on top of the branch, the review going on'
complete -c git-review -n "not __fish_seen_subcommand_from $subcommands" -f -a end -d 'Return to the branch with your edits, unstaged'
complete -c git-review -n "not __fish_seen_subcommand_from $subcommands" -f -a status -d 'The branch and the commits under review'
complete -c git-review -n "not __fish_seen_subcommand_from $subcommands" -f -a forget -d 'Drop the review state'
complete -c git-review -n "not __fish_seen_subcommand_from $subcommands" -f -a skill -d 'The guide for an agent'
complete -c git-review -n "not __fish_seen_subcommand_from $subcommands" -f -a selftest -d 'Run the tests'
complete -c git-review -n "not __fish_seen_subcommand_from $subcommands" -f -a help -d 'The usage'

# start: a branch or a commit
complete -c git-review -n "__fish_seen_subcommand_from start" -f -a "(git for-each-ref --format='%(refname:short)' refs/heads refs/remotes 2>/dev/null)" -d Branch
complete -c git-review -n "__fish_seen_subcommand_from start" -f -a "(git log --format='%h%x09%s' -n 30 2>/dev/null)"

# commit: git commit's options, then paths
complete -c git-review -n "__fish_seen_subcommand_from commit" -s m -l message -r -d 'The message'
complete -c git-review -n "__fish_seen_subcommand_from commit" -l no-verify -d 'Skip the hooks'
complete -c git-review -n "__fish_seen_subcommand_from commit" -s q -l quiet -d Quiet
