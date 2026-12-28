import base64
import os
import sys
import unittest
from unittest import mock

import support
import host
from prompts import FULL_ACCESS, READ_ONLY


def request(**changes):
    message = {
        "repo": "octo/repo",
        "path": "/clones/repo",
        "mode": "ask",
        "text": "why?",
        "engine": "claude",
        "model": "default",
        "access": FULL_ACCESS,
        "pr": 5,
    }
    message.update(changes)
    return message


class RepositoryNameTest(unittest.TestCase):
    def test_names_that_could_be_flags_or_paths_are_refused(self):
        for name in ("octo/repo", ".github/x", "a_b/c.d"):
            self.assertTrue(host.is_valid_repo(name), name)
        for name in ("-x/y", "o/-r", "../..", "o/..", "o", "o/r/s", "o r/x"):
            self.assertFalse(host.is_valid_repo(name), name)


class ParseRequestTest(unittest.TestCase):
    def setUp(self):
        self.config = {"claude": sys.executable, "codex": sys.executable, "cursor": sys.executable, "path": os.path.dirname(sys.executable)}
        patcher = mock.patch.object(host, "candidates_for", return_value=["/clones/repo"])
        patcher.start()
        self.addCleanup(patcher.stop)

    def parse(self, **changes):
        return host.parse_request(self.config, request(**changes))

    def test_a_plain_question_is_accepted(self):
        parsed = self.parse()
        self.assertEqual((parsed["kind"], parsed["access"], parsed["isolated"]), (host.PULL_REQUEST, FULL_ACCESS, False))

    def test_isolated_runs_are_read_only(self):
        self.assertEqual(self.parse(worktree=True)["access"], READ_ONLY)

    def test_a_review_starts_a_new_session(self):
        session = "12345678-1234-1234-1234-123456789abc"
        self.assertIsNone(self.parse(mode="review", session_id=session)["session_id"])
        self.assertEqual(self.parse(session_id=session)["session_id"], session)

    def test_bad_values_are_refused(self):
        bad = [
            {"repo": "-x/y"},
            {"pr": 0},
            {"mode": "delete"},
            {"model": "--dangerously-skip-permissions"},
            {"engine": "unknown"},
            {"access": "root"},
            {"session_id": "not-a-session"},
            {"text": "  "},
            {"path": "/somewhere/else"},
            {"history": "x"},
            {"selection": "x"},
        ]
        for change in bad:
            with self.assertRaises((ValueError, TypeError), msg=str(change)):
                self.parse(**change)

    def test_modes_depend_on_the_kind_of_page(self):
        self.assertEqual(self.parse(kind=host.ISSUE, mode="fix")["access"], FULL_ACCESS)
        self.assertEqual(self.parse(kind=host.REPOSITORY, pr=None)["pr"], 0)
        for change in ({"kind": host.ISSUE, "mode": "review"}, {"kind": host.REPOSITORY, "mode": "fix"}, {"kind": host.ISSUE, "pr": 0}):
            with self.assertRaises(ValueError, msg=str(change)):
                self.parse(**change)

    def test_the_page_must_belong_to_the_repository(self):
        self.assertTrue(self.parse(kind=host.REPOSITORY, page="https://github.com/octo/repo/blob/main/a.py#L3")["page"])
        for page in ("https://github.com/octo/repo-evil/x", "https://example.com/octo/repo", "https://github.com/octo/repo\nx"):
            with self.assertRaises(ValueError, msg=page):
                self.parse(kind=host.REPOSITORY, page=page)

    def test_a_read_only_agent_cannot_fix(self):
        with self.assertRaises(ValueError):
            self.parse(engine="cursor", mode="fix")
        self.assertEqual(self.parse(engine="cursor")["access"], READ_ONLY)
        self.assertIsNone(self.parse(engine="cursor", session_id="12345678-1234-1234-1234-123456789abc")["session_id"])


class AgentEnvironmentTest(unittest.TestCase):
    ENVIRONMENT = {"PATH": "/bin", "GH_TOKEN": "a", "GITHUB_TOKEN": "b", "GH_ENTERPRISE_TOKEN": "c", "GITHUB_ENTERPRISE_TOKEN": "d", "ANTHROPIC_API_KEY": "e"}

    def test_read_only_agent_gets_no_github_tokens(self):
        self.assertEqual(host.agent_environment(self.ENVIRONMENT, READ_ONLY), {"PATH": "/bin", "ANTHROPIC_API_KEY": "e"})

    def test_full_access_agent_keeps_the_environment(self):
        self.assertEqual(host.agent_environment(self.ENVIRONMENT, FULL_ACCESS), self.ENVIRONMENT)


class TextStreamTest(unittest.TestCase):
    def setUp(self):
        self.sent = []
        patcher = mock.patch.object(host, "send", side_effect=self.sent.append)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_stage_lines_become_stage_messages(self):
        stream = host.TextStream("r1")
        with mock.patch.object(host, "TEXT_FLUSH_SECONDS", 0):
            stream.feed("[[stage: Correctness]]\nFirst line\nsecond")
            stream.feed(" half\n[[stage: Security review]]\nReport")
        stream.close()
        kinds = [(message["type"], message["text"], message.get("append")) for message in self.sent]
        self.assertEqual(
            kinds,
            [
                ("stage", "Correctness", None),
                ("text", "First line\n", False),
                ("text", "second half\n", True),
                ("stage", "Security review", None),
                ("text", "Report", False),
            ],
        )

    def test_blank_text_is_not_sent(self):
        stream = host.TextStream("r1")
        stream.feed("\n\n")
        stream.close()
        self.assertEqual(self.sent, [])


class MediaTest(unittest.TestCase):
    def setUp(self):
        self.root = support.temporary_directory(self)
        self.sent = []
        patcher = mock.patch.object(host, "send", side_effect=self.sent.append)
        patcher.start()
        self.addCleanup(patcher.stop)

    def write(self, name, data):
        path = os.path.join(self.root, name)
        with open(path, "wb") as file:
            file.write(data)
        return path

    def test_a_video_is_sent_in_chunks(self):
        data = bytes(range(256)) * 10
        path = self.write("check.MP4", data)
        with mock.patch.object(host, "MEDIA_CHUNK_BYTES", 1000):
            host.handle_media({}, {"id": "m1", "path": path})
        chunks = [message for message in self.sent if message["type"] == "media-chunk"]
        self.assertEqual(len(chunks), 3)
        self.assertEqual(b"".join(base64.b64decode(chunk["data"]) for chunk in chunks), data)
        self.assertEqual(self.sent[-1], {"type": "media-end", "id": "m1", "mime": "video/mp4", "size": len(data)})

    def test_other_files_are_refused(self):
        secret = self.write("id_rsa", b"key")
        link = os.path.join(self.root, "shot.png")
        os.symlink(secret, link)
        for path in (secret, link, os.path.join(self.root, "missing.png"), self.root):
            host.handle_media({}, {"path": path})
            self.assertEqual(self.sent[-1]["type"], "media-error")
        self.assertFalse([message for message in self.sent if message["type"] == "media-chunk"])

    def test_a_large_file_is_refused(self):
        path = self.write("long.webm", b"x" * 50)
        with mock.patch.object(host, "MAX_MEDIA_BYTES", 10):
            host.handle_media({}, {"path": path})
        self.assertEqual(self.sent[-1]["type"], "media-error")


class UnexpectedErrorTest(unittest.TestCase):
    def test_the_panel_is_told_when_a_run_fails_in_an_unforeseen_way(self):
        sent = []
        host.state["running"] = True
        with mock.patch.object(host, "send", side_effect=sent.append), mock.patch.object(host, "parse_request", side_effect=KeyError("boom")):
            host.run({"path": os.environ["PATH"], "roots": []}, {"id": "r1"})
        self.assertEqual([message["type"] for message in sent], ["error"])
        self.assertEqual(sent[0]["id"], "r1")
        self.assertIn("unexpected error", sent[0]["message"])
        self.assertFalse(host.state["running"])


class UpdateTest(unittest.TestCase):
    def setUp(self):
        self.root = support.temporary_directory(self)
        self.sent = []
        patcher = mock.patch.object(host, "send", side_effect=self.sent.append)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.origin = support.make_repository(self.root, "origin")
        installer = "#!/bin/sh\necho \"$@\" > installed.txt\n"
        support.commit(self.origin, {"install.sh": installer, "host/host.py": "VERSION = 1\n"}, "first")
        self.installation = os.path.join(self.root, "app")
        support.run_git(self.root, "clone", "--quiet", self.origin, self.installation)
        self.config = {"roots": ["/code", "/work"], "path": os.environ["PATH"]}

    def update(self):
        with mock.patch.object(host, "BASE_DIR", os.path.join(self.installation, "host")):
            host.handle_update(self.config, {"id": "u1"})
        return self.sent[-1]

    def test_update_pulls_the_new_version_and_runs_the_installer(self):
        support.commit(self.origin, {"host/host.py": "VERSION = 2\n"}, "second")
        self.assertEqual(self.update(), {"type": "updated", "id": "u1"})
        with open(os.path.join(self.installation, "host", "host.py")) as updated:
            self.assertEqual(updated.read(), "VERSION = 2\n")
        with open(os.path.join(self.installation, "installed.txt")) as installed:
            self.assertEqual(installed.read().strip(), "/code /work")

    def test_a_diverged_copy_is_left_alone(self):
        support.commit(self.origin, {"host/host.py": "VERSION = 2\n"}, "second")
        support.commit(self.installation, {"host/host.py": "VERSION = 9\n"}, "local change")
        answer = self.update()
        self.assertEqual(answer["type"], "update-error")
        self.assertIn("git pull failed", answer["message"])
        self.assertFalse(os.path.exists(os.path.join(self.installation, "installed.txt")))

    def test_a_copy_without_git_cannot_update_itself(self):
        plain = os.path.join(self.root, "plain", "host")
        os.makedirs(plain)
        with mock.patch.object(host, "BASE_DIR", plain):
            host.handle_update(self.config, {"id": "u2"})
        self.assertEqual(self.sent[-1]["type"], "update-error")


class LimitTest(unittest.TestCase):
    def test_a_rejected_limit_becomes_a_limit_outcome(self):
        outcome = host.with_limit({"type": "error", "message": "stopped"}, {"status": host.LIMIT_REJECTED, "resets_at": 5, "window": "five_hour"})
        self.assertEqual(outcome, {"type": "limited", "message": "stopped", "resets_at": 5, "window": "five_hour"})

    def test_a_limit_is_recognised_by_its_text(self):
        self.assertEqual(host.with_limit({"type": "error", "message": "You've hit your usage limit"}, None)["type"], "limited")
        self.assertEqual(host.with_limit({"type": "error", "message": "boom"}, None)["type"], "error")
        self.assertEqual(host.with_limit({"type": "done"}, None), {"type": "done"})


if __name__ == "__main__":
    unittest.main()
