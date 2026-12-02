#!/usr/bin/env python3
"""Install the quality tools ub-mode asks for: crapper, dryer and mutator.

Clones each one next to the main checkout of this repository (mutator needs
../crapper), checks out the commit pinned below, and creates its virtualenv
with this Python, on macOS, Linux and Windows. The tools' own scripts expect
.venv/bin/python, which a Windows venv does not have, so this script installs
them the same way on every system and prints how to run them.

    python .claude/skills/ub-mode/install_tools.py            # install what is missing, pinned
    python .claude/skills/ub-mode/install_tools.py --update   # move them to their latest commit

The pinned commits are the ones this repository was checked with. A tool
already installed is left at the commit it is on; --update moves it to the
latest commit of its repository, on purpose. Nothing is written inside this
repository; the tools write their results to .metrics/ when they run, and
that is ignored by git.
"""

import argparse
import os
import subprocess
import sys
from pathlib import Path

# crapper first: mutator needs it. Commit, and its date, checked with this
# repository; change them together with the run that checks the new ones.
TOOLS = {
    "crapper": "fdd0c01387e4211c74b23c2cdd11c06d90883838",  # 2026-11-26
    "dryer": "ad371d460854b937039410d2c3889a4da94a753a",    # 2026-11-25
    "mutator": "264dc965fa79b60942018143e7e323b517635a69",  # 2026-11-26
}
URL = "https://github.com/unclebob/{}"
MIN_PYTHON = (3, 11)


def git(*args, cwd=None):
    out = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    return out.stdout.strip() if out.returncode == 0 else None


def main_checkout():
    """The main checkout, also when this runs from a worktree.

    --show-toplevel would give the worktree, and a worktree may sit inside
    the repository (.claude/worktrees/<slug>): the tools would land in it.
    The common .git directory is the main checkout's.
    """
    common = git("rev-parse", "--path-format=absolute", "--git-common-dir")
    if not common:
        sys.exit("Run this from inside the repository.")
    return Path(common).resolve().parent


def venv_python(tool_dir):
    bin_dir = "Scripts" if os.name == "nt" else "bin"
    exe = "python.exe" if os.name == "nt" else "python"
    return tool_dir / ".venv" / bin_dir / exe


def run(cmd):
    print("  $", " ".join(str(c) for c in cmd))
    subprocess.run(cmd, check=True)


def check_clone(tool, tool_dir):
    """Stop with what to do if tool_dir is not a complete clone of the tool."""
    origin = git("-C", str(tool_dir), "remote", "get-url", "origin") or ""
    if not (tool_dir / ".git").exists() or f"unclebob/{tool}" not in origin:
        what = "not a clone of " + URL.format(tool)
    elif not (tool_dir / "pyproject.toml").exists():
        what = "an incomplete clone (an interrupted git clone?)"
    else:
        return
    sys.exit(f"  {tool_dir} is {what}. Move or delete it, and run this again.")


def install(tool, pinned, base, update):
    tool_dir = base / tool
    print(f"{tool}:")
    if not tool_dir.exists():
        run(["git", "clone", "--quiet", URL.format(tool), str(tool_dir)])
        if not update:
            run(["git", "-C", str(tool_dir), "checkout", "--quiet", pinned])
    check_clone(tool, tool_dir)
    before = git("-C", str(tool_dir), "rev-parse", "HEAD")
    if update:
        run(["git", "-C", str(tool_dir), "fetch", "--quiet", "origin"])
        run(["git", "-C", str(tool_dir), "checkout", "--quiet", "origin/HEAD"])
    head = git("-C", str(tool_dir), "rev-parse", "HEAD")

    py = venv_python(tool_dir)
    if not py.exists():
        run([sys.executable, "-m", "venv", str(tool_dir / ".venv")])
    if not py.exists():
        sys.exit(f"  the venv has no {py}")
    # Installed once, and again when the commit changed: an editable install
    # follows the code, but not new dependencies.
    present = subprocess.run([str(py), "-c", f"import {tool}"],
                             capture_output=True).returncode == 0
    if not present or head != before:
        run([str(py), "-m", "pip", "install", "--quiet",
             "--disable-pip-version-check", "-e", str(tool_dir)])

    note = "pinned" if head == pinned else f"not the pinned {pinned[:7]}"
    print(f"  ready at {head[:7]} ({note})")
    return py


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--update", action="store_true",
                        help="move the tools to the latest commit of their repositories")
    parser.add_argument("--dir", type=Path,
                        help="where to put the tools (default: next to the main checkout)")
    args = parser.parse_args()

    if sys.version_info < MIN_PYTHON:
        sys.exit("The tools need Python %d.%d or later; this is %s."
                 % (*MIN_PYTHON, sys.version.split()[0]))
    root = main_checkout()
    base = (args.dir or root.parent).resolve()
    base.mkdir(parents=True, exist_ok=True)

    pythons = {tool: install(tool, pinned, base, args.update)
               for tool, pinned in TOOLS.items()}

    print("\nRun them from the root of the repository:")
    for tool, py in pythons.items():
        try:
            shown = os.path.relpath(py, root)
        except ValueError:  # another drive on Windows
            shown = str(py)
        print(f"  {shown} -m {tool}")
    print("\nStart with crapper --no-coverage and dryer; see CONTRIBUTING.md.")


if __name__ == "__main__":
    main()
