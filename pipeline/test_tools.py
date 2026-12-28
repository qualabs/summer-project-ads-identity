"""
Tests for tools.py, the one way the pipeline and the ad packaging run a tool.
No tool runs: run is a stand-in for subprocess.run.

  python -m unittest discover pipeline
"""

import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tools  # noqa: E402


def fails(error):
    def run(cmd, **kwargs):
        raise error(cmd)
    return run


class Step(unittest.TestCase):
    def test_returns_what_the_tool_wrote(self):
        def run(cmd, **kwargs):
            self.assertTrue(kwargs["check"])
            self.assertTrue(kwargs["capture_output"])
            return subprocess.CompletedProcess(cmd, 0, stdout="{}")
        self.assertEqual(tools.step(run, ["node", "x.mjs"], "x", capture_output=True).stdout, "{}")

    def test_a_missing_tool_is_named(self):
        with self.assertRaises(tools.Failed) as e:
            tools.step(fails(lambda cmd: FileNotFoundError()), ["c2patool", "ad.mp4"], "c2patool")
        self.assertEqual(str(e.exception), "c2patool is not on the PATH")

    def test_a_failing_tool_gives_the_last_line_it_wrote(self):
        error = lambda cmd: subprocess.CalledProcessError(  # noqa: E731
            1, cmd, stderr="Error: could not sign\nCaused by:\n    resource not found: thumb.jpg\n\n")
        with self.assertRaises(tools.Failed) as e:
            tools.step(fails(error), ["c2patool"], "c2patool")
        self.assertEqual(str(e.exception), "c2patool failed: resource not found: thumb.jpg")

    def test_a_tool_that_wrote_nothing_gives_its_exit_code(self):
        for stderr in (None, "", "\n  \n"):
            with self.subTest(stderr=stderr), self.assertRaises(tools.Failed) as e:
                tools.step(fails(lambda cmd: subprocess.CalledProcessError(3, cmd, stderr=stderr)),
                           ["node"], "wmtool.mjs embed")
            self.assertEqual(str(e.exception), "wmtool.mjs embed failed: exit code 3")


if __name__ == "__main__":
    unittest.main()
