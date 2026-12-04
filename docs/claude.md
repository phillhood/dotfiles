# Claude Code hooks

The hooks in `platform/shared/claude/.claude/hooks/` are registered in
`tools/canonical/.claude/settings.json`; merge that into `~/.claude/settings.json` after adding one.

| Hook | Event | Does |
|---|---|---|
| `uv-python.sh` | `PreToolUse` Bash, PowerShell | Refuses `python`, `python3`, `pip`, `pip3`; use `uv run python` |
| `commit-msg-guard.sh` | `PreToolUse` Bash, PowerShell | Refuses commit subjects that aren't lowercase conventional commits, and attribution trailers |
| `worktree-guard.sh` | `PreToolUse` Bash, Edit, Write, MultiEdit, NotebookEdit | Refuses writes in a repo's main checkout |
| `herdr-worktree.sh` | session, cwd and worktree events | Shows the worktree name on the Herdr pane |

## One worktree per session

Several sessions can run in the same repo, and in one shared checkout they commit and push each
other's work. `worktree-guard.sh` makes each session work in its own worktree, so it refuses, in a
repo's main checkout:

- editing or creating a tracked or new file;
- `git add`, `am`, `apply`, `checkout`, `cherry-pick`, `clean`, `commit`, `merge`, `mv`, `pull`,
  `push`, `rebase`, `reset`, `restore`, `revert`, `rm`, `stash` and `switch`.

It allows reads, `git fetch`, `git pull --ff-only` (to bring main up to date), `git worktree` and
`git branch`, untracked files the repo ignores, repos with no commits yet, and anything outside a
repo. It finds the repo from the file path after resolving symlinks (so editing a stowed
`~/.zshrc` counts as editing the dotfiles checkout), or for git from `-C` and any `cd` earlier in
the command, scoped to its subshell. Heredoc bodies and comments are not read as commands. A
directory it cannot resolve, such as one in a variable or `cd -`, is let through.

The flow: `EnterWorktree` (or `git worktree add .claude/worktrees/<name> -b <name> origin/main`), work
and commit there, then either open a PR from the branch or, in repos that commit straight to main,
`git rebase origin/main` and `git push origin HEAD:main`. Back in the main checkout,
`git pull --ff-only` brings it up to date, and `git worktree remove` cleans up.

It guards against a session forgetting, not against one trying to get round it. A git command
inside a quoted or backticked command substitution, or inside an unquoted heredoc body, is not
seen. Only Claude Code runs these hooks; Codex and pi sessions are not covered.
