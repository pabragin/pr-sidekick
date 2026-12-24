import json
import os
import unittest
from unittest import mock

import support
import checkout


class ValidationTest(unittest.TestCase):
    def test_branch_names_with_shell_characters_are_refused(self):
        for name in ("feature/x-1", "release-1.2", "user/fix_thing"):
            self.assertTrue(checkout.is_safe_branch(name), name)
        for name in ("a;id", "$(id)", "-x", "a..b", "/a", "a/", "a.lock", "", None, "a b"):
            self.assertFalse(checkout.is_safe_branch(name), name)

    def test_commit_ids_are_hex_only(self):
        self.assertEqual(checkout.as_commit(" ABCDEF1 "), "abcdef1")
        for value in ("--upload-pack=x", "main", "", None, "abc"):
            self.assertIsNone(checkout.as_commit(value))

    def test_file_anchor_matches_the_one_github_uses(self):
        self.assertEqual(checkout.file_anchor("README.md"), "b335630551682c19a781afebcf4d07bf978fb1f8ac04c6bf87428ed5106870f5")


class IssueReferencesTest(unittest.TestCase):
    def test_closing_issues_and_references_in_the_text(self):
        details = {
            "closingIssuesReferences": [{"number": 4, "repository": {"name": "repo", "owner": {"login": "octo"}}}],
            "body": "Fixes #4, see #9 and https://github.com/other/lib/issues/7, not #12 itself or color #fff",
        }
        self.assertEqual(checkout.issue_references("octo/repo", 12, details), [("octo/repo", 4), ("octo/repo", 9), ("other/lib", 7)])

    def test_the_number_of_references_is_limited(self):
        details = {"body": " ".join(f"#{number}" for number in range(1, 30))}
        self.assertEqual(len(checkout.issue_references("octo/repo", 99, details)), checkout.MAX_LINKED_ISSUES)


class RepositoryTest(unittest.TestCase):
    def setUp(self):
        self.root = support.temporary_directory(self)
        self.environment = support.environment()

    def test_any_remote_matches_and_origin_wins(self):
        clone = support.make_repository(
            self.root,
            "app",
            {"origin": "https://github.com/Upstream/App.git", "mine": "git@github.com:me/app.git", "other": "https://example.com/x/y.git"},
        )
        self.assertEqual(checkout.remotes(self.environment, clone), {"upstream/app": "origin", "me/app": "mine"})
        self.assertEqual(checkout.remote_for(self.environment, clone, "Me/App"), "mine")
        self.assertEqual(checkout.remote_for(self.environment, clone, "nobody/none"), checkout.DEFAULT_REMOTE)

    def test_index_finds_clones_in_the_roots_and_takes_overrides(self):
        first = support.make_repository(self.root, "one", {"origin": "https://github.com/octo/one.git"})
        fork = support.make_repository(self.root, "fork-of-one", {"origin": "https://github.com/me/one.git", "upstream": "https://github.com/octo/one.git"})
        elsewhere = support.temporary_directory(self)
        linked = support.make_repository(elsewhere, "two", {"work": "git@work:octo/two.git"})
        index = checkout.build_index(self.environment, {"roots": [self.root], "repos": {"Octo/Two": linked}})
        self.assertEqual(index["octo/one"], [first, fork])
        self.assertEqual(index["me/one"], [fork])
        self.assertEqual(index["octo/two"], [linked])

    def test_link_clone_checks_the_remote_and_remembers_the_folder(self):
        clone = support.make_repository(self.root, "app", {"fork": "https://github.com/me/app.git"})
        config_path = os.path.join(self.root, "config.json")
        with open(config_path, "w") as config_file:
            json.dump({"roots": []}, config_file)
        config = checkout.link_clone(self.environment, config_path, "Me/App", clone)
        self.assertEqual(config["repos"], {"me/app": clone})
        with self.assertRaises(ValueError):
            checkout.link_clone(self.environment, config_path, "someone/else", clone)
        with self.assertRaises(ValueError):
            checkout.link_clone(self.environment, config_path, "me/app", self.root)


class PullRequestRefsTest(unittest.TestCase):
    def setUp(self):
        self.root = support.temporary_directory(self)
        self.environment = support.environment()
        self.clone = support.make_repository(self.root, "app")
        self.base = support.commit(self.clone, {"src/deep/module.py": "one\ntwo\nthree\n", "README.md": "hello\n"}, "base")
        self.head = support.commit(self.clone, {"src/deep/module.py": "one\nTWO\nthree\nfour\n"}, "change")
        support.run_git(self.clone, "update-ref", checkout.base_ref(3), self.base)
        support.run_git(self.clone, "update-ref", checkout.head_ref(3), self.head)

    def test_stored_refs_and_changed_files(self):
        self.assertEqual(checkout.stored_refs(self.environment, self.clone, 3), (self.head, self.base))
        self.assertEqual(checkout.changed_files(self.environment, self.clone, self.base, self.head), ["src/deep/module.py"])
        self.assertEqual(checkout.stored_refs(self.environment, self.clone, 4), (None, None))

    def test_a_shortened_path_is_located_in_the_tree(self):
        self.assertEqual(checkout.locate_file(self.environment, self.clone, 3, "deep/module.py"), "src/deep/module.py")
        self.assertEqual(checkout.locate_file(self.environment, self.clone, 0, "module.py"), "src/deep/module.py")
        self.assertIsNone(checkout.locate_file(self.environment, self.clone, 3, "missing.py"))

    def test_selection_reads_the_lines_from_git(self):
        selection = {"anchor": checkout.file_anchor("src/deep/module.py"), "side": checkout.NEW_SIDE, "start": 2, "end": 3}
        described = checkout.describe_selection(self.environment, self.clone, self.head, self.base, ["src/deep/module.py"], selection)
        self.assertEqual((described["path"], described["text"], described["old"]), ("src/deep/module.py", "TWO\nthree", False))
        selection["side"] = checkout.OLD_SIDE
        old = checkout.describe_selection(self.environment, self.clone, self.head, self.base, ["src/deep/module.py"], selection)
        self.assertEqual(old["text"], "two\nthree")

    def test_selection_with_an_unknown_anchor_keeps_only_the_text(self):
        described = checkout.describe_selection(self.environment, self.clone, self.head, self.base, [], {"anchor": "x", "text": "picked"})
        self.assertEqual(described, {"text": "picked"})
        self.assertIsNone(checkout.describe_selection(self.environment, self.clone, self.head, self.base, [], {"anchor": "x"}))

    def test_worktree_is_checked_out_reset_and_removed_inside_its_root(self):
        worktrees = os.path.join(self.root, "worktrees")
        with mock.patch.object(checkout, "WORKTREE_ROOT", worktrees):
            directory = checkout.prepare_worktree(self.environment, self.clone, "Octo/App", 3, self.head)
            self.assertEqual(directory, os.path.join(worktrees, "octo", "app", "pr-3"))
            self.assertEqual(support.run_git(directory, "rev-parse", "HEAD"), self.head)
            support.write(directory, "stray.txt", "x")
            support.write(directory, "README.md", "changed\n")
            checkout.discard_changes(self.environment, directory)
            self.assertFalse(os.path.exists(os.path.join(directory, "stray.txt")))
            self.assertEqual(support.run_git(directory, "status", "--porcelain"), "")
            checkout.prepare_worktree(self.environment, self.clone, "octo/app", 3, self.base)
            self.assertEqual(support.run_git(directory, "rev-parse", "HEAD"), self.base)
            outside = os.path.join(self.root, "keep")
            os.makedirs(outside)
            checkout.remove_worktree_directory(outside)
            self.assertTrue(os.path.isdir(outside))
            checkout.remove_worktree_directory(directory)
            self.assertFalse(os.path.exists(directory))

    def test_worktree_needs_a_commit(self):
        with self.assertRaises(ValueError):
            checkout.prepare_worktree(self.environment, self.clone, "octo/app", 3, None)


if __name__ == "__main__":
    unittest.main()
