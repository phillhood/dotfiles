# Claude Code hooks

The hooks in `platform/shared/claude/.claude/hooks/` are registered in
`tools/canonical/.claude/settings.json`; merge that into `~/.claude/settings.json` after adding one.

| Hook | Event | Does |
|---|---|---|
| `uv-python.sh` | `PreToolUse` Bash, PowerShell | Refuses `python`, `python3`, `pip`, `pip3`; use `uv run python` |
| `commit-msg-guard.sh` | `PreToolUse` Bash, PowerShell | Refuses commit subjects that aren't lowercase conventional commits, and attribution trailers |
| `worktree-guard.sh` | `PreToolUse` Bash, Edit, Write, MultiEdit, NotebookEdit | Refuses writes in a repo's main checkout |
| `herdr-worktree.sh` | session, cwd and worktree events | Shows the worktree name on the Herdr pane |
| `herdr-subagent.sh` | `SubagentStart`, `SubagentStop` | Shows each native subagent in Herdr as a read-only pane |

## Native subagents in Herdr

In a session running in an hc terminal, `herdr-subagent.sh` opens a terminal for each native
subagent, nested under the session, named `<agent type>-<first 6 of its id>` and labelled
`claude.subagent=<agent type>`. The `my-side` sidebar uses the label to list these under "Claude
subagents", apart from hc workers, and opens a helper with no pane as a peek. It runs the same
script as `herdr-subagent.sh view <transcript>`, which follows the subagent's transcript in
`<session>/subagents/agent-<id>.jsonl` and prints each tool call, its text and its final report.

- `SubagentStop` fires at the end of every subagent turn, including a background subagent pausing
  to wait on a shell or monitor, and `SubagentStart` fires again when it resumes. The only done
  signal is the `SubagentHandback` call in the transcript, matched as
  `"name":"SubagentHandback","input"` because the tool's definition is in the transcript too.
- Start skips a subagent that has already handed back (a leftover monitor can wake it) or whose
  viewer is still live. Stop keeps the viewer while the payload's `background_tasks` lists the
  subagent as `running` and it hasn't handed back, which is a pause; otherwise it kills and removes
  the viewer, so one that failed or was cancelled goes too.
- Names are cut to hc's 32 characters. A viewer whose transcript never appears gives up after 60s.
- The viewer runs with `--no-notify`, or hc types an exit note into the session each time one ends.
- Cleanup runs synchronously: a backgrounded `hc rm` is killed when the hook returns.
- The pane is read-only. Steer a subagent through its session with `SendMessage`.

## One worktree per session

Several sessions can run in the same repo, and in one shared checkout they commit and push each
other's work. `worktree-guard.sh` makes each session work in its own worktree, so it refuses, in the
main checkout of a repo that opts in:

- editing or creating a tracked or new file;
- `git add`, `am`, `apply`, `checkout`, `cherry-pick`, `clean`, `commit`, `merge`, `mv`, `pull`,
  `push`, `rebase`, `reset`, `restore`, `revert`, `rm`, `stash` and `switch`.

It allows reads, `git fetch`, `git pull --ff-only` and `git merge --ff-only` (to bring main up to
date), `git worktree` and
`git branch`, untracked files the repo ignores, repos with no commits yet, and anything outside a
repo. It finds the repo from the file path after resolving symlinks (so editing a symlink
into a guarded checkout counts as editing that checkout), or for git from `-C` and any `cd` earlier in
the command, scoped to its subshell. Heredoc bodies and comments are not read as commands. A
directory it cannot resolve, such as one in a variable or `cd -`, is let through.

The guard is off unless a repo opts in with `git config claude.requireWorktree true`, run in that
clone. Turn it on for shared, PR-based repos where several sessions work at once; leave it off for
repos like this one, whose main checkout is the live config. It is local config rather than a
tracked file, so each clone and each machine opts in on its own, and a fresh clone is unguarded
until it does.

The flow: `EnterWorktree` (or `git worktree add .claude/worktrees/<name> -b <name> origin/main`), work
and commit there, then either open a PR from the branch or, in repos that commit straight to main,
`git rebase origin/main` and `git push origin HEAD:main`. Back in the main checkout,
`git pull --ff-only` brings it up to date, and `git worktree remove` cleans up.

It guards against a session forgetting, not against one trying to get round it. A git command
inside a quoted or backticked command substitution, or inside an unquoted heredoc body, is not
seen. Only Claude Code runs these hooks; Codex and pi sessions are not covered.
