import json
import os
import pathlib
import subprocess
import tempfile
import time
import unittest

_ROOT = pathlib.Path(__file__).resolve().parents[2]
_SCRIPT = _ROOT / "platform" / "shared" / "claude" / ".claude" / "hooks" / "herdr-subagent.sh"

_FAKE_HC = """#!/bin/sh
printf '%s\\n' "$*" >> "$HC_FAKE_LOG"
if [ "$1" = get ] && [ -n "$HC_FAKE_LIVE" ] && [ "$2" = "$HC_FAKE_LIVE" ]; then
  echo '{"state":"live"}'
fi
exit 0
"""

_HANDBACK = {
    "type": "assistant",
    "message": {"content": [{"type": "tool_use", "name": "SubagentHandback", "input": {"message": "Found 3 files."}}]},
}
_TOOL_DEFINITION = {
    "type": "api-request-blob",
    "message": {"tools": [{"name": "SubagentHandback", "description": "Deliver the final report."}]},
}
_TOOL = {
    "type": "assistant",
    "message": {"content": [{"type": "tool_use", "name": "Bash", "input": {"command": "ls -la"}}]},
}


class TestHerdrSubagentHook(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = pathlib.Path(self._tmp.name).resolve()
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        fake = bin_dir / "hc"
        fake.write_text(_FAKE_HC)
        fake.chmod(0o755)
        self.log = self.tmp / "hc.log"
        self.env = {
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "HOME": str(self.tmp),
            "HC_TERMINAL_ID": "t1",
            "HC_FAKE_LOG": str(self.log),
        }
        self.subagents = self.tmp / "proj" / "sess" / "subagents"
        self.subagents.mkdir(parents=True)
        self.transcript = self.subagents / "agent-abc123def456.jsonl"

    def payload(self, event, agent_type="Explore"):
        return {
            "hook_event_name": event,
            "session_id": "sess",
            "transcript_path": str(self.tmp / "proj" / "sess.jsonl"),
            "cwd": str(self.tmp),
            "agent_id": "abc123def456",
            "agent_type": agent_type,
        }

    def run_hook(self, payload, env=None):
        return subprocess.run(
            [str(_SCRIPT)],
            input=json.dumps(payload),
            env=self.env if env is None else env,
            capture_output=True,
            text=True,
            timeout=10,
        )

    def calls(self):
        return self.log.read_text().splitlines() if self.log.exists() else []

    def write_transcript(self, *lines):
        self.transcript.write_text("".join(self.line(line) for line in lines))

    @staticmethod
    def line(entry):
        return json.dumps(entry, separators=(",", ":")) + "\n"

    def test_start_opens_a_viewer_on_the_subagent_transcript_without_parent_notes(self):
        r = self.run_hook(self.payload("SubagentStart"))
        self.assertEqual(r.returncode, 0, r.stderr)
        run = [c for c in self.calls() if c.startswith("run ")]
        self.assertEqual(
            run,
            [
                f"run --bg --no-notify --name explore-abc123 --label claude.subagent=explore "
                f"--cwd {self.tmp} {_SCRIPT} view {self.transcript}"
            ],
        )

    def test_start_names_the_viewer_with_only_safe_characters(self):
        self.run_hook(self.payload("SubagentStart", agent_type="codex:Codex Rescue/x"))
        run = [c for c in self.calls() if c.startswith("run ")]
        self.assertIn("--name codex-codex-rescue-x-abc123 ", run[0])

    def test_start_does_nothing_when_the_viewer_is_already_live(self):
        env = dict(self.env, HC_FAKE_LIVE="explore-abc123")
        self.run_hook(self.payload("SubagentStart"), env=env)
        self.assertFalse([c for c in self.calls() if c.startswith("run ")])

    def test_start_does_nothing_after_the_subagent_has_handed_back(self):
        self.write_transcript(_TOOL, _HANDBACK)
        self.run_hook(self.payload("SubagentStart"))
        self.assertEqual(self.calls(), [])

    def test_stop_of_a_paused_subagent_keeps_the_viewer(self):
        self.write_transcript(_TOOL_DEFINITION, _TOOL)
        payload = self.payload("SubagentStop")
        payload["background_tasks"] = [
            {"id": "abc123def456", "type": "subagent", "status": "running"},
            {"id": "b1", "type": "monitor", "status": "running"},
        ]
        r = self.run_hook(payload)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.calls(), [])

    def test_stop_without_handback_of_a_subagent_no_longer_running_removes_the_viewer(self):
        self.write_transcript(_TOOL_DEFINITION, _TOOL)
        payload = self.payload("SubagentStop")
        payload["background_tasks"] = [{"id": "other", "type": "subagent", "status": "running"}]
        self.run_hook(payload)
        self.assertEqual(self.calls(), ["kill explore-abc123", "rm explore-abc123"])

    def test_start_keeps_long_names_within_the_hc_limit(self):
        self.run_hook(self.payload("SubagentStart", agent_type="security-compliance-reviewer-extended"))
        run = [c for c in self.calls() if c.startswith("run ")]
        name = run[0].split("--name ")[1].split(" ")[0]
        self.assertLessEqual(len(name), 32)
        self.assertTrue(name.endswith("-abc123"))

    def test_stop_after_handback_kills_and_removes_the_viewer(self):
        self.write_transcript(_TOOL, _HANDBACK)
        self.run_hook(self.payload("SubagentStop"))
        self.assertEqual(self.calls(), ["kill explore-abc123", "rm explore-abc123"])

    def test_outside_hc_it_does_nothing(self):
        env = {k: v for k, v in self.env.items() if k != "HC_TERMINAL_ID"}
        r = self.run_hook(self.payload("SubagentStart"), env=env)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.calls(), [])

    def test_view_prints_tool_calls_and_the_final_report_then_exits(self):
        self.write_transcript(_TOOL, _HANDBACK)
        r = subprocess.run(
            [str(_SCRIPT), "view", str(self.transcript)],
            env=self.env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("▸ Bash\x1b[0m ls -la", r.stdout)
        self.assertIn("Found 3 files.", r.stdout)

    def test_view_follows_lines_written_after_it_starts(self):
        self.write_transcript(_TOOL_DEFINITION, _TOOL)
        p = subprocess.Popen(
            [str(_SCRIPT), "view", str(self.transcript)],
            env=self.env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        handback = self.line(_HANDBACK)
        with self.transcript.open("a") as f:
            f.write(handback[:20])
            f.flush()
            time.sleep(0.5)
            f.write(handback[20:])
        out, err = p.communicate(timeout=10)
        self.assertEqual(p.returncode, 0, err)
        self.assertIn("ls -la", out)
        self.assertIn("Found 3 files.", out)


if __name__ == "__main__":
    unittest.main()
