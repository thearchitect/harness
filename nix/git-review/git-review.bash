# bash completion of git review (nix/git-review/git-review.sh): git's own completion loads
# this file for `git review …` (its _completion_loader, git-review) and calls _git_review.

_git_review() {
	local subcommands="start commit end status forget skill selftest help"
	local subcommand

	subcommand=$(__git_find_on_cmdline "$subcommands")
	case "$subcommand" in
		"")
			__gitcomp "$subcommands"
			;;
		start)
			__git_complete_refs
			;;
		commit)
			if [ -n "$(__git_find_on_cmdline "--")" ]; then
				__git_complete_index_file "--others --modified --deleted --directory --no-empty-directory"
			else
				__gitcomp "--message= --file= --no-verify --signoff --gpg-sign --no-gpg-sign --edit --no-edit --fixup= --quiet --"
			fi
			;;
		*) ;;
	esac
}
