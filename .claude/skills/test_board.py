"""Unit tests for board.py: the parts that don't talk to GitHub."""
import contextlib
import io
import unittest
from unittest import mock

import board


def project(title, closed=False, fields=()):
    return {"id": title, "title": title, "closed": closed, "fields": {"nodes": list(fields)}}


STATUS = {"id": "F1", "name": "Status", "options": [
    {"id": "a", "name": "Backlog"}, {"id": "b", "name": "In progress"}]}


class PickProject(unittest.TestCase):
    def test_the_only_open_project_is_the_board(self):
        self.assertEqual(board.pick_project([project("anything")], "repo")["title"], "anything")

    def test_a_closed_project_is_not_the_board(self):
        picked = board.pick_project([project("old", closed=True), project("new")], "repo")
        self.assertEqual(picked["title"], "new")

    def test_among_several_the_one_named_like_the_repository(self):
        picked = board.pick_project([project("other"), project("repo")], "repo")
        self.assertEqual(picked["title"], "repo")

    def test_several_and_none_named_like_the_repository_is_refused(self):
        with self.assertRaises(board.BoardError):
            board.pick_project([project("one"), project("two")], "repo")

    def test_no_project_is_refused(self):
        with self.assertRaises(board.BoardError):
            board.pick_project([], "repo")


class StatusOptions(unittest.TestCase):
    def test_the_status_field_gives_its_id_and_columns(self):
        # Fields that are not single-select come back as empty objects.
        field_id, options = board.status_options(project("p", fields=[{}, STATUS]))
        self.assertEqual(field_id, "F1")
        self.assertEqual(options, {"Backlog": "a", "In progress": "b"})

    def test_a_project_without_status_is_refused(self):
        other = {"id": "F2", "name": "Size", "options": []}
        with self.assertRaises(board.BoardError):
            board.status_options(project("p", fields=[other]))


class MatchColumn(unittest.TestCase):
    OPTIONS = {"Backlog": "a", "In progress": "b"}

    def test_a_column_is_found_whatever_its_capitals(self):
        self.assertEqual(board.match_column("in PROGRESS", self.OPTIONS), "In progress")

    def test_an_unknown_column_is_refused_naming_the_real_ones(self):
        with self.assertRaises(board.BoardError) as raised:
            board.match_column("doing", self.OPTIONS)
        self.assertIn("Backlog, In progress", str(raised.exception))


class CommandLine(unittest.TestCase):
    def main(self, *argv, run=None):
        """board.main with gh never really run: (exit code, what it printed on stderr)."""
        stderr = io.StringIO()
        no_gh = AssertionError("gh was run")
        with mock.patch.object(board.subprocess, "run", side_effect=run or no_gh), \
                contextlib.redirect_stderr(stderr):
            code = board.main(list(argv))
        return code, stderr.getvalue()

    def test_a_wrong_command_is_a_usage_error(self):
        self.assertEqual(board.main(["move", "57"]), 64)

    def test_a_bad_issue_number_is_refused_before_gh_runs(self):
        for argv in (["status", "abc"], ["move", "5x", "Backlog"], ["sub", "48", "#57"], ["sub", "", "57"]):
            with self.subTest(argv=argv):
                code, printed = self.main(*argv)
                self.assertEqual(code, 1)
                self.assertIn("board: Not an issue number", printed)

    def test_a_missing_gh_is_a_board_error(self):
        code, printed = self.main("columns", run=FileNotFoundError(2, "No such file", "gh"))
        self.assertEqual(code, 1)
        self.assertIn("board: gh is not installed", printed)


if __name__ == "__main__":
    unittest.main()
