#!/usr/bin/env python3
"""Install the quality tools ub-mode asks for: crapper, dryer and mutator.

Clones each one next to this repository (mutator needs ../crapper) and
creates its virtualenv with this Python, on macOS, Linux and Windows. The
tools' own scripts expect .venv/bin/python, which a Windows venv does not
have, so this script installs them the same way on every system and prints
how to run them.

    python .claude/skills/ub-mode/install_tools.py            # install what is missing
    python .claude/skills/ub-mode/install_tools.py --update   # also pull the latest

A tool already there is left as it is unless --update is given. Nothing is
written inside this repository; the tools write their results to .metrics/
when they run, and that is ignored by git.
"""

import argparse
import os
import subprocess
import sys
from pathlib import Path

TOOLS = ["crapper", "dryer", "mutator"]  # crapper first: mutator needs it
URL = "https://github.com/unclebob/{}"
MIN_PYTHON = (3, 11)


def repo_root():
    out = subprocess.run(["git", "rev-parse", "--show-toplevel"],
                         capture_output=True, text=True, check=True)
    return Path(out.stdout.strip())


def venv_python(tool_dir):
    bin_dir = "Scripts" if os.name == "nt" else "bin"
    exe = "python.exe" if os.name == "nt" else "python"
    return tool_dir / ".venv" / bin_dir / exe


def run(cmd, **kw):
    print("  $", " ".join(str(c) for c in cmd))
    subprocess.run(cmd, check=True, **kw)


def install(tool, base, update):
    tool_dir = base / tool
    print(f"{tool}:")
    if not tool_dir.exists():
        run(["git", "clone", "--quiet", URL.format(tool), str(tool_dir)])
    elif update:
        run(["git", "-C", str(tool_dir), "pull", "--quiet", "--ff-only"])
    py = venv_python(tool_dir)
    if not py.exists():
        run([sys.executable, "-m", "venv", str(tool_dir / ".venv")])
    if not py.exists():
        sys.exit(f"  the venv has no {py}")
    # Installed on every run with --update (the code may have changed), and
    # once otherwise: the import tells whether it is already there.
    present = subprocess.run([str(py), "-c", f"import {tool}"],
                             capture_output=True).returncode == 0
    if update or not present:
        run([str(py), "-m", "pip", "install", "--quiet",
             "--disable-pip-version-check", "-e", str(tool_dir)])
    commit = subprocess.run(["git", "-C", str(tool_dir), "log", "-1", "--format=%h"],
                            capture_output=True, text=True).stdout.strip()
    print(f"  ready at {commit}")
    return py


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--update", action="store_true",
                        help="pull the latest version of tools already cloned")
    parser.add_argument("--dir", type=Path,
                        help="where to put the tools (default: next to this repository)")
    args = parser.parse_args()

    if sys.version_info < MIN_PYTHON:
        sys.exit("The tools need Python %d.%d or later; this is %s."
                 % (*MIN_PYTHON, sys.version.split()[0]))
    root = repo_root()
    base = (args.dir or root.parent).resolve()
    base.mkdir(parents=True, exist_ok=True)

    pythons = {tool: install(tool, base, args.update) for tool in TOOLS}

    print("\nRun them from the root of this repository:")
    for tool, py in pythons.items():
        try:
            shown = os.path.relpath(py, root)
        except ValueError:  # another drive on Windows
            shown = str(py)
        print(f"  {shown} -m {tool}")
    print("\nStart with crapper --no-coverage and dryer; see CONTRIBUTING.md.")


if __name__ == "__main__":
    main()
