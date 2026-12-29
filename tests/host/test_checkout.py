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


class FixInCloneTest(unittest.TestCase):
    def setUp(self):
        self.environment = support.environment()
        self.clone = support.make_repository(support.temporary_directory(self), "clone")
        self.first = support.commit(self.clone, {"a.txt": "one\n"}, "first")
        self.head = support.commit(self.clone, {"a.txt": "two\n"}, "second")

    def test_a_clean_clone_at_the_head_is_used(self):
        self.assertTrue(checkout.can_fix_in_clone(self.environment, self.clone, self.head))

    def test_a_clean_clone_behind_the_head_is_used(self):
        support.run_git(self.clone, "reset", "--hard", "--quiet", self.first)
        self.assertTrue(checkout.can_fix_in_clone(self.environment, self.clone, self.head))

    def test_signing_is_read_from_the_configuration(self):
        self.assertFalse(checkout.signs_commits(self.environment, self.clone))
        support.run_git(self.clone, "config", "commit.gpgsign", "true")
        self.assertTrue(checkout.signs_commits(self.environment, self.clone))

    def test_untracked_files_do_not_matter(self):
        support.write(self.clone, "notes.txt", "mine\n")
        self.assertTrue(checkout.can_fix_in_clone(self.environment, self.clone, self.head))

    def test_uncommitted_changes_are_refused(self):
        support.write(self.clone, "a.txt", "edited\n")
        self.assertFalse(checkout.can_fix_in_clone(self.environment, self.clone, self.head))

    def test_staged_changes_are_refused(self):
        support.write(self.clone, "a.txt", "edited\n")
        support.run_git(self.clone, "add", "a.txt")
        self.assertFalse(checkout.can_fix_in_clone(self.environment, self.clone, self.head))

    def test_unpushed_commits_are_refused(self):
        support.commit(self.clone, {"b.txt": "local\n"}, "local only")
        self.assertFalse(checkout.can_fix_in_clone(self.environment, self.clone, self.head))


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

    def test_only_a_remote_hosted_on_github_matches(self):
        clone = support.make_repository(
            self.root,
            "spellings",
            {
                "ssh": "ssh://git@github.com:22/one/ssh.git",
                "port": "https://GitHub.com:443/one/port",
                "slash": "https://github.com/one/slash/",
                "path": "https://example.com/github.com/two/path.git",
                "suffix": "https://github.com.example.com/two/suffix.git",
                "prefix": "https://mygithub.com/two/prefix.git",
                "scp": "git@example.com:github.com/two/scp.git",
                "userinfo": "https://github.com@example.com/two/userinfo.git",
                "fragment": "https://example.com#@github.com/two/fragment.git",
                "query": "https://example.com?@github.com/two/query.git",
                "dot": "https://github.com./two/dot.git",
            },
        )
        self.assertEqual(checkout.remotes(self.environment, clone), {"one/ssh": "ssh", "one/port": "port", "one/slash": "slash"})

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

    def test_an_exact_path_wins_and_dot_folders_are_found(self):
        repository = support.make_repository(support.temporary_directory(self), "paths")
        files = {"README.md": "root\n", "docs/README.md": "docs\n", ".github/workflows/tests.yml": "x\n", "src/a.py": "a\n"}
        support.commit(repository, files, "files")
        expected = {
            "docs/README.md": "docs/README.md",
            ".github/workflows/tests.yml": ".github/workflows/tests.yml",
            "./src/a.py": "src/a.py",
            "a.py": "src/a.py",
            "other/docs/README.md": "docs/README.md",
        }
        for cited, found in expected.items():
            self.assertEqual(checkout.locate_file(self.environment, repository, 0, cited), found, cited)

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


class ReviewQueueTest(unittest.TestCase):
    def test_drafts_and_foreign_links_are_left_out(self):
        found = [
            {"repository": {"nameWithOwner": "octo/app"}, "number": 3, "title": "T" * 500, "url": "https://github.com/octo/app/pull/3", "author": {"login": "ann"}, "isDraft": False},
            {"repository": {"nameWithOwner": "octo/app"}, "number": 4, "title": "Draft", "url": "https://github.com/octo/app/pull/4", "author": {"login": "ann"}, "isDraft": True},
            {"repository": {"nameWithOwner": "octo/app"}, "number": 5, "title": "Odd", "url": "https://example.com/x", "author": None, "isDraft": False},
        ]
        with mock.patch.object(checkout, "run_gh", return_value=mock.Mock(returncode=0, stdout=json.dumps(found))):
            items = checkout.review_queue({})
        self.assertEqual([(item["repo"], item["number"], item["author"]) for item in items], [("octo/app", 3, "ann")])
        self.assertEqual(len(items[0]["title"]), checkout.MAX_QUEUE_TITLE_CHARS)

    def test_a_failed_search_is_not_an_empty_queue(self):
        with mock.patch.object(checkout, "run_gh", return_value=None):
            self.assertIsNone(checkout.review_queue({}))


class ReviewThreadsTest(unittest.TestCase):
    def answer(self, nodes, returncode=0):
        body = json.dumps({"data": {"repository": {"pullRequest": {"reviewThreads": {"nodes": nodes}}}}})
        return mock.Mock(returncode=returncode, stdout=body)

    def thread(self, **fields):
        comments = [{"databaseId": 11, "author": {"login": "rev"}, "body": "Rename this"}, {"databaseId": 12, "author": None, "body": "x" * 9000}]
        return {"isResolved": False, "isOutdated": False, "path": "a.py", "line": 5, "originalLine": 3, "comments": {"nodes": comments}, **fields}

    def test_only_unresolved_threads_are_returned(self):
        nodes = [self.thread(), self.thread(isResolved=True), self.thread(line=None, isOutdated=True), self.thread(comments={"nodes": []})]
        with mock.patch.object(checkout, "run_gh", return_value=self.answer(nodes)) as run_gh:
            threads = checkout.review_threads({}, "octo/app", 7)
        self.assertEqual([(thread["line"], thread["outdated"], thread["comment_id"]) for thread in threads], [(5, False, 11), (3, True, 11)])
        self.assertEqual(threads[0]["comments"][0], {"author": "rev", "body": "Rename this"})
        self.assertEqual(threads[0]["comments"][1]["author"], "")
        self.assertEqual(len(threads[0]["comments"][1]["body"]), checkout.MAX_THREAD_COMMENT_CHARS)
        arguments = run_gh.call_args[0][1]
        self.assertIn("owner=octo", arguments)
        self.assertIn("number=7", arguments)

    def test_a_failed_lookup_is_not_an_empty_list(self):
        with mock.patch.object(checkout, "run_gh", return_value=None):
            self.assertIsNone(checkout.review_threads({}, "octo/app", 7))
        with mock.patch.object(checkout, "run_gh", return_value=self.answer([], returncode=1)):
            self.assertIsNone(checkout.review_threads({}, "octo/app", 7))
        with mock.patch.object(checkout, "run_gh", return_value=mock.Mock(returncode=0, stdout='{"data": {"repository": null}}')):
            self.assertIsNone(checkout.review_threads({}, "octo/app", 7))


if __name__ == "__main__":
    unittest.main()
