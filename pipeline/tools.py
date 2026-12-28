"""
tools.py

How the pipeline and the ad packaging run an outside tool (c2patool, node,
ffmpeg): a missing tool or a failing one is a Failed that says which and why,
not a traceback.
"""

import subprocess


class Failed(Exception):
    """A step failed: a tool is missing or failed, or (recover.py) the
    repository couldn't be reached. The message says which and why."""


def last_line(text):
    """The last line a tool wrote that isn't blank, or None."""
    lines = [line.strip() for line in (text or "").splitlines() if line.strip()]
    return lines[-1] if lines else None


def step(run, cmd, what, **kwargs):
    """Runs one tool and returns its CompletedProcess. A missing tool, or one
    that fails, is a Failed: with the tool's name, or with what it was doing
    and the last line it wrote (its exit code when it wrote none)."""
    try:
        return run(cmd, check=True, **kwargs)
    except FileNotFoundError:
        raise Failed(f"{cmd[0]} is not on the PATH") from None
    except subprocess.CalledProcessError as e:
        raise Failed(f"{what} failed: {last_line(e.stderr) or f'exit code {e.returncode}'}") from None
