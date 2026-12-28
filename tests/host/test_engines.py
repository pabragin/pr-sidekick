import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import support
from engines import DEFAULT_MODEL, ENGINES, NOT_INSTALLED, READY, CursorEngine
from prompts import FULL_ACCESS, READ_ONLY

CONFIG = {"claude": sys.executable, "codex": sys.executable, "path": os.path.dirname(sys.executable)}


class ClaudeCommandTest(unittest.TestCase):
    def command(self, *arguments):
        return ENGINES["claude"].command(CONFIG, *arguments)

    def test_full_access_adds_no_permission_flags(self):
        command = self.command(None, None, FULL_ACCESS, False, None)
        for flag in ("--restricted", "--permission-mode", "--allowedTools", "--model", "--resume"):
            self.assertNotIn(flag, command)

    def test_read_only_is_restricted_to_a_tool_list(self):
        command = self.command("opus", "session-1", READ_ONLY, True, None)
        self.assertIn("--restricted", command)
        self.assertEqual(command[command.index("--permission-mode") + 1], "dontAsk")
        self.assertEqual(command[command.index("--tools") + 1], "Read,Grep,Glob,Bash")
        self.assertEqual(command[command.index("--model") + 1], "opus")
        self.assertEqual(command[command.index("--resume") + 1], "session-1")

    def test_read_only_has_no_command_that_reads_a_file_by_path(self):
        command = self.command(None, None, READ_ONLY, False, None)
        allowed = command[command.index("--allowedTools") + 1 : command.index("--disallowedTools")]
        self.assertNotIn("Bash(git blame:*)", allowed)
        self.assertIn("Bash(git blame:*)", command[command.index("--disallowedTools") + 1 : command.index("--restricted")])

    def test_a_fix_gets_its_commands_and_its_denials(self):
        editing = {"commands": ["git add:*", "git push origin feature"], "denied": ["*git push*--force*"]}
        command = self.command(None, None, FULL_ACCESS, False, editing)
        allowed = command[command.index("--allowedTools") + 1 : command.index("--disallowedTools")]
        self.assertIn("Edit", allowed)
        self.assertIn("Bash(git push origin feature)", allowed)
        self.assertEqual(command[command.index("--disallowedTools") + 1], "Bash(*git push*--force*)")
        self.assertNotIn("--permission-mode", command)


class ClaudeParserTest(unittest.TestCase):
    def setUp(self):
        self.parse = ENGINES["claude"].parser("/clone")

    def test_streamed_text_is_not_repeated_by_the_full_message(self):
        delta = {"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Hel"}}}
        self.assertEqual(self.parse(delta), [{"type": "text", "text": "Hel", "partial": True}])
        full = {"type": "assistant", "message": {"content": [{"type": "text", "text": "Hello"}]}}
        self.assertEqual(self.parse(full), [])
        self.assertEqual(self.parse(full), [{"type": "text", "text": "Hello"}])

    def test_subagent_text_is_ignored_and_its_tools_are_shown(self):
        nested = {"type": "assistant", "parent_tool_use_id": "t", "message": {"content": [{"type": "text", "text": "inner"}, {"type": "tool_use", "name": "Grep", "input": {"pattern": "foo"}}]}}
        self.assertEqual(self.parse(nested), [{"type": "step", "text": "Search for foo"}])

    def test_tools_are_described(self):
        content = [
            {"type": "tool_use", "name": "Read", "input": {"file_path": "/clone/src/a.py"}},
            {"type": "tool_use", "name": "Bash", "input": {"command": "git diff a b", "description": "Show the diff"}},
        ]
        steps = self.parse({"type": "assistant", "message": {"content": content}})
        self.assertEqual(steps, [{"type": "step", "text": "Read src/a.py"}, {"type": "step", "text": "Show the diff", "detail": "git diff a b"}])

    def test_session_result_and_limit_events(self):
        self.assertEqual(self.parse({"type": "system", "subtype": "init", "session_id": "s"}), [{"type": "session", "session_id": "s"}])
        self.assertEqual(self.parse({"type": "result", "total_cost_usd": 0.5}), [{"type": "done", "cost_usd": 0.5}])
        self.assertEqual(self.parse({"type": "result", "is_error": True, "result": "bad"}), [{"type": "error", "message": "bad"}])
        limit = self.parse({"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "resetsAt": 9, "rateLimitType": "five_hour"}})
        self.assertEqual((limit[0]["type"], limit[0]["status"], limit[0]["window"]), ("limit", "rejected", "five_hour"))


class CodexTest(unittest.TestCase):
    def test_command_uses_the_sandbox_of_the_access_mode(self):
        read = ENGINES["codex"].command(CONFIG, "gpt-x", None, READ_ONLY, False, None)
        self.assertIn('sandbox_mode="read-only"', read)
        self.assertEqual(read[read.index("-m") + 1], "gpt-x")
        resumed = ENGINES["codex"].command(CONFIG, None, "thread-1", FULL_ACCESS, False, None)
        self.assertEqual(resumed[1:4], ["exec", "resume", "thread-1"])
        self.assertIn('sandbox_mode="workspace-write"', resumed)

    def test_full_access_can_reach_the_network_and_write_to_the_git_directory(self):
        engine = ENGINES["codex"]
        with tempfile.TemporaryDirectory() as directory:
            subprocess.run(["git", "init", "-q", directory], check=True)
            placed = engine.place_arguments(dict(os.environ), FULL_ACCESS, directory)
            self.assertEqual(placed[-1], "-")
            self.assertEqual(placed[1], f"sandbox_workspace_write.writable_roots={json.dumps([os.path.join(os.path.realpath(directory), '.git')])}")
            self.assertEqual(engine.place_arguments(dict(os.environ), READ_ONLY, directory), ["-"])
            worktree = os.path.join(os.path.realpath(directory), "tree")
            subprocess.run(["git", "-C", directory, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "c"], check=True)
            subprocess.run(["git", "-C", directory, "worktree", "add", "-q", worktree], check=True)
            git_directory = os.path.join(os.path.realpath(directory), ".git")
            roots = json.dumps([git_directory, os.path.join(git_directory, "worktrees", "tree")])
            self.assertEqual(engine.place_arguments(dict(os.environ), FULL_ACCESS, worktree)[1], f"sandbox_workspace_write.writable_roots={roots}")
        self.assertIn("sandbox_workspace_write.network_access=true", engine.command(CONFIG, None, None, FULL_ACCESS, False, None))
        self.assertNotIn("sandbox_workspace_write.network_access=true", engine.command(CONFIG, None, None, READ_ONLY, False, None))
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(engine.place_arguments(dict(os.environ), FULL_ACCESS, directory), ["-"])

    def test_parser_reads_commands_messages_and_errors(self):
        parse = ENGINES["codex"].parser("/clone")
        self.assertEqual(parse({"type": "thread.started", "thread_id": "t"}), [{"type": "session", "session_id": "t"}])
        started = {"type": "item.started", "item": {"type": "command_execution", "command": "/bin/zsh -lc 'git status'"}}
        self.assertEqual(parse(started), [{"type": "step", "text": "git status"}])
        message = {"type": "item.completed", "item": {"type": "agent_message", "text": "Done"}}
        self.assertEqual(parse(message), [{"type": "text", "text": "Done"}])
        self.assertEqual(parse({"type": "turn.failed", "error": {"message": "no"}}), [{"type": "error", "message": "no"}])

    def test_parser_drops_directive_lines(self):
        parse = ENGINES["codex"].parser("/clone")
        message = lambda text: {"type": "item.completed", "item": {"type": "agent_message", "text": text}}
        self.assertEqual(parse(message('::browser-complete{title="Found browser access unavailable"}')), [])
        self.assertEqual(parse(message('Checked.\n::browser-complete{title="x"}\nPosted.')), [{"type": "text", "text": "Checked.\nPosted."}])
        self.assertEqual(parse(message("Use `::set-output{a}` inline")), [{"type": "text", "text": "Use `::set-output{a}` inline"}])


class CursorTest(unittest.TestCase):
    def setUp(self):
        self.directory = support.temporary_directory(self)
        launcher = os.path.join(self.directory, "cursor-agent")
        agent = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fake_cursor_agent.py")
        with open(launcher, "w") as script:
            script.write(f'#!/bin/sh\nexec "{sys.executable}" "{agent}" "$@"\n')
        os.chmod(launcher, os.stat(launcher).st_mode | stat.S_IXUSR)
        self.config = {"cursor": launcher, "path": self.directory + os.pathsep + os.environ["PATH"], "models": {}}
        self.environment = dict(os.environ, PATH=self.config["path"])
        cache = mock.patch.object(CursorEngine, "model_cache_path", lambda engine: os.path.join(self.directory, "models.json"))
        cache.start()
        self.addCleanup(cache.stop)

    def stream(self, model):
        engine = ENGINES["cursor"]
        return list(engine.stream(self.config, self.environment, model, None, READ_ONLY, False, None, self.directory, "Review", lambda process: None))

    def test_a_turn_streams_steps_and_text_and_declines_permissions(self):
        messages = self.stream("fast-one")
        self.assertEqual(messages[0], {"type": "step", "text": "Read README.md"})
        self.assertEqual("".join(message["text"] for message in messages if message["type"] == "text"), "Looks fine. Permission was cancelled.")
        self.assertEqual(messages[-1], {"type": "done"})

    def test_an_unknown_model_is_an_error(self):
        self.assertEqual(self.stream("missing")[-1]["type"], "error")

    def test_description_lists_the_models_the_agent_offers(self):
        described = ENGINES["cursor"].describe(self.config, self.environment)
        self.assertEqual((described["state"], described["readonly"], described["resumable"]), (READY, True, False))
        self.assertEqual([model["id"] for model in described["models"]], [DEFAULT_MODEL, "fast-one", "deep-two"])

    def test_a_missing_agent_is_reported_with_the_way_to_install_it(self):
        described = ENGINES["cursor"].describe({"path": self.directory + "/nothing"}, self.environment)
        self.assertEqual(described["state"], NOT_INSTALLED)
        self.assertEqual(described["fix"][0]["text"], "Install the Cursor CLI")


if __name__ == "__main__":
    unittest.main()
