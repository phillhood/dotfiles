import json
import pathlib
import subprocess
import tempfile
import unittest

_ROOT = pathlib.Path(__file__).resolve().parents[2]
_SCRIPT = _ROOT / "platform" / "shared" / "claude" / ".claude" / "hooks" / "worktree-guard.sh"


def git(cwd, *args):
    subprocess.run(
        ["git", "-C", str(cwd), "-c", "user.name=t", "-c", "user.email=t@t", *args],
        check=True,
        capture_output=True,
    )


class TestWorktreeGuard(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = pathlib.Path(self._tmp.name).resolve()
        self.main = self.tmp / "repo"
        self.main.mkdir()
        git(self.main, "init", "-q", "-b", "main")
        (self.main / ".gitignore").write_text(".dev/\n")
        (self.main / "a.txt").write_text("a\n")
        git(self.main, "add", ".")
        git(self.main, "commit", "-q", "-m", "init")
        git(self.main, "config", "claude.requireWorktree", "true")
        self.wt = self.main / ".claude" / "worktrees" / "w"
        git(self.main, "worktree", "add", "-q", str(self.wt), "-b", "w")
        self.outside = self.tmp / "plain"
        self.outside.mkdir()

    def run_hook(self, tool, tool_input, cwd):
        payload = {"tool_name": tool, "tool_input": tool_input, "cwd": str(cwd)}
        return subprocess.run(
            [str(_SCRIPT)], input=json.dumps(payload), capture_output=True, text=True
        )

    def assertRefused(self, r):
        self.assertEqual(r.returncode, 2, r.stderr)
        self.assertIn("EnterWorktree", r.stderr)

    def assertAllowed(self, r):
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_edit_of_tracked_file_in_main_checkout_is_refused(self):
        for tool in ("Edit", "Write", "MultiEdit"):
            with self.subTest(tool=tool):
                self.assertRefused(self.run_hook(tool, {"file_path": str(self.main / "a.txt")}, self.main))

    def test_new_file_in_main_checkout_is_refused(self):
        self.assertRefused(self.run_hook("Write", {"file_path": str(self.main / "new" / "b.txt")}, self.main))

    def test_relative_path_resolves_against_cwd(self):
        self.assertRefused(self.run_hook("Edit", {"file_path": "a.txt"}, self.main))

    def test_notebook_in_main_checkout_is_refused(self):
        self.assertRefused(self.run_hook("NotebookEdit", {"notebook_path": str(self.main / "n.ipynb")}, self.main))

    def test_edit_in_worktree_is_allowed(self):
        self.assertAllowed(self.run_hook("Edit", {"file_path": str(self.wt / "a.txt")}, self.wt))

    def test_edit_of_main_checkout_file_from_a_worktree_is_refused(self):
        self.assertRefused(self.run_hook("Edit", {"file_path": str(self.main / "a.txt")}, self.wt))

    def test_ignored_file_in_main_checkout_is_allowed(self):
        self.assertAllowed(self.run_hook("Write", {"file_path": str(self.main / ".dev" / "x.md")}, self.main))

    def test_file_outside_any_repo_is_allowed(self):
        self.assertAllowed(self.run_hook("Write", {"file_path": str(self.outside / "x")}, self.outside))

    def test_repo_without_commits_is_allowed(self):
        fresh = self.tmp / "fresh"
        fresh.mkdir()
        git(fresh, "init", "-q")
        self.assertAllowed(self.run_hook("Write", {"file_path": str(fresh / "x")}, fresh))
        self.assertAllowed(self.run_hook("Bash", {"command": "git add x && git commit -m 'feat: x'"}, fresh))

    def test_writing_git_commands_in_main_checkout_are_refused(self):
        for cmd in (
            "git commit -m 'fix: x'",
            "git push origin main",
            "git add a.txt",
            "git pull",
            "git pull --rebase",
            "git merge w",
            "git checkout -b x",
            "git switch x",
            "git rebase origin/main",
            "git stash",
            "git reset --hard",
            "git restore a.txt",
            "git status && git commit -am 'fix: x'",
            "FOO=1 git -c core.x=y commit -m 'fix: x'",
        ):
            with self.subTest(cmd=cmd):
                self.assertRefused(self.run_hook("Bash", {"command": cmd}, self.main))

    def test_read_only_git_in_main_checkout_is_allowed(self):
        for cmd in (
            "git status",
            "git log --oneline origin/main..HEAD",
            "git diff",
            "git fetch -q",
            "git pull --ff-only",
            "git merge --ff-only w",
            "git worktree add .claude/worktrees/x -b x",
            "git worktree remove .claude/worktrees/x",
            "git branch -D x",
            "echo git commit",
            "rg 'git push'",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.run_hook("Bash", {"command": cmd}, self.main))

    def test_repo_not_opted_in_by_git_config_is_allowed(self):
        for value in ("false", None):
            with self.subTest(value=value):
                if value is None:
                    git(self.main, "config", "--unset", "claude.requireWorktree")
                else:
                    git(self.main, "config", "claude.requireWorktree", value)
                self.assertAllowed(self.run_hook("Edit", {"file_path": str(self.main / "a.txt")}, self.main))
                self.assertAllowed(self.run_hook("Bash", {"command": "git commit -am 'fix: x'"}, self.main))

    def test_writing_git_in_worktree_is_allowed(self):
        for cmd in ("git commit -m 'fix: x'", "git push origin HEAD:main", "git rebase origin/main"):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.run_hook("Bash", {"command": cmd}, self.wt))

    def test_cd_and_dash_c_choose_the_repo(self):
        self.assertRefused(self.run_hook("Bash", {"command": f"cd {self.main} && git commit -m 'fix: x'"}, self.outside))
        self.assertRefused(self.run_hook("Bash", {"command": f"git -C {self.main} push"}, self.wt))
        self.assertAllowed(self.run_hook("Bash", {"command": f"cd {self.wt} && git commit -m 'fix: x'"}, self.main))
        self.assertAllowed(self.run_hook("Bash", {"command": f"git -C {self.wt} commit -m 'fix: x'"}, self.main))
        self.assertAllowed(self.run_hook("Bash", {"command": "cd .claude/worktrees/w && git commit -m 'fix: x'"}, self.main))

    def test_heredoc_bodies_and_comments_are_not_commands(self):
        for cmd in (
            "cat <<'EOF'\ngit push origin main\nEOF",
            "cat <<-EOF > x\n\tgit commit -m x\n\tEOF\necho done",
            "echo hi # example; git push",
            "# git commit -m x\ngit status",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.run_hook("Bash", {"command": cmd}, self.main))
        self.assertRefused(self.run_hook("Bash", {"command": "cat <<'EOF'\nx\nEOF\ngit push"}, self.main))

    def test_heredoc_delimiters_match_bash(self):
        for cmd in (
            "cat <<'END-TEXT'\ngit push\nEND-TEXT",
            "cat <<\\EOF\ngit push\nEOF",
            "cat<<'EOF'\ngit push\nEOF",
            "cat <<'EOF'\nEOF \ngit push\nEOF",
            "cat <<'EOF'\n\tEOF\ngit push\nEOF",
            "git log 2>&1 | head",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.run_hook("Bash", {"command": cmd}, self.main))
        self.assertRefused(self.run_hook("Bash", {"command": "cat <<END-TEXT\nhello\nEND-TEXT\ngit push"}, self.main))

    def test_comment_does_not_grant_ff_only(self):
        self.assertRefused(self.run_hook("Bash", {"command": "git pull # --ff-only"}, self.main))

    def test_cd_in_a_pipeline_or_background_does_not_leak(self):
        self.assertRefused(self.run_hook("Bash", {"command": f"cd {self.wt} | cat; git push"}, self.main))
        self.assertRefused(self.run_hook("Bash", {"command": f"cd {self.wt} & wait; git push"}, self.main))
        self.assertAllowed(self.run_hook("Bash", {"command": f"cd {self.main} | cat; git commit -m x"}, self.wt))
        self.assertRefused(self.run_hook("Bash", {"command": f"true && cd {self.main} && git commit -m x"}, self.wt))

    def test_subshell_cd_does_not_leak(self):
        self.assertRefused(self.run_hook("Bash", {"command": f"(cd {self.wt} && git status); git commit -m x"}, self.main))
        self.assertAllowed(self.run_hook("Bash", {"command": f"(cd {self.main} && git status); git commit -m x"}, self.wt))
        self.assertRefused(self.run_hook("Bash", {"command": f"(cd {self.main} && git commit -m x)"}, self.wt))

    def test_cd_options_are_skipped(self):
        self.assertRefused(self.run_hook("Bash", {"command": f"cd -- {self.main} && git commit -m x"}, self.wt))
        self.assertRefused(self.run_hook("Bash", {"command": f"cd -P {self.main} && git commit -m x"}, self.wt))

    def test_tracked_file_matching_an_ignore_rule_is_refused(self):
        (self.main / ".dev").mkdir()
        (self.main / ".dev" / "kept.md").write_text("x\n")
        git(self.main, "add", "-f", ".dev/kept.md")
        git(self.main, "commit", "-q", "-m", "kept")
        self.assertRefused(self.run_hook("Edit", {"file_path": str(self.main / ".dev" / "kept.md")}, self.main))

    def test_symlink_into_main_checkout_is_refused(self):
        link = self.outside / "rc"
        link.symlink_to(self.main / "a.txt")
        self.assertRefused(self.run_hook("Edit", {"file_path": str(link)}, self.outside))
        dirlink = self.outside / "d"
        dirlink.symlink_to(self.main)
        self.assertRefused(self.run_hook("Write", {"file_path": str(dirlink / "new.txt")}, self.outside))

    def test_git_outside_any_repo_is_allowed(self):
        self.assertAllowed(self.run_hook("Bash", {"command": "git commit -m 'fix: x'"}, self.outside))

    def test_other_tools_are_allowed(self):
        self.assertAllowed(self.run_hook("Read", {"file_path": str(self.main / "a.txt")}, self.main))


if __name__ == "__main__":
    unittest.main()
