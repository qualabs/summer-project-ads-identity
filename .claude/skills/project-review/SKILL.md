---
name: project-review
description: Review a diff or a pull request against the rules of this repository (HAND IDs only as placeholders, CONTRACTS.md kept with the code, who reads what, nothing sensitive committed, the piece's README and tests, English), on top of the built-in /code-review for bugs. Use when the user runs /project-review, asks to review a branch or a pull request of this repo, or before opening a pull request ("revisá este PR", "review my branch", "está listo para PR?").
argument-hint: "[pull request number | nothing for the current branch]"
---

# Project review

Checks a change against what only this repository knows: the rules in
`CLAUDE.md`, the formats in `CONTRACTS.md` and what `CONTRIBUTING.md` forbids.
The built-in `/code-review` looks for bugs; this skill runs it and adds the
project's own checks.

What to review: `$ARGUMENTS`

## 1. Get the change

- **A pull request number**: `gh pr diff <n>` and `gh pr view <n>` for its
  description and commits. To run the tests, use a checkout of its branch;
  don't switch the branch the user is on (use a worktree, or ask).
- **Nothing**: the current branch against `main`, uncommitted changes
  included: `git diff origin/main...HEAD` plus `git status` and `git diff`.

Read `CLAUDE.md` and `CONTRACTS.md` as they are in the change, then the diff.
List the pieces it touches (the top-level folders).

If the diff is empty, say so and stop.

## 2. The project's checks

For each one, the answer is **must fix**, **worth a look** or **ok**. Report a
problem only with the file and line where it is.

### HAND IDs

HAND IDs come only from the C2PA manifest, never from the repository.

- Search the added lines for anything shaped like an ID: `10.<digits>/…`.
- The only ones allowed are placeholders, `10.23/AAAA-…`, in code, tests,
  fixtures, docs and commit messages.
- Anything else is **must fix**, even in a test or a comment. Don't repeat the
  value in the report: give the file and line.

### Contracts

`CONTRACTS.md` has a table of who writes and who reads each format.

- If the change modifies what a piece writes or how a piece reads one of
  those formats (a field, a name, an attribute, a file path, an exit code),
  `CONTRACTS.md` must change in the same commit. If it does not: **must fix**.
- If `CONTRACTS.md` changes, the pull request or the ticket must say the
  change was asked for. If nothing says so: **worth a look**, as a question.
- If `CONTRACTS.md` changes and the code does not, check its "Status" column
  still tells the truth.

### Who reads what

- The player takes the HAND IDs it shows and checks only from the SVTA2053
  `EXT-X-DATERANGE`, whichever path the ad came through. The ad's segments
  may carry the same payload as ID3 (contract 3, "In the segments"): the
  player compares them with the playlist's, it never shows or checks them in
  their place. Reading the IDs from the VAST, a JSON file, a query string or
  a constant is **must fix**.
- The ad server builds the VAST from `hand_ids.json`. It never opens the
  video.
- A missing bridge output means the ad is not served. Code that serves it
  without IDs, or falls back to default IDs, is **must fix**.

### Nothing sensitive

- No media in the commit (`.mp4`, `.ts`, `.m4s`, `.mov`, `.wav`, images of
  people), and nothing under `out/` or `media_src/`.
- No credentials: keys, tokens, account secrets, a `.env`, a Terraform state
  or `.tfvars` with values.
- No real people's names, data or likenesses. Test identities are synthetic.

Any of these is **must fix**, and say that it also has to leave the branch's
history before the pull request, not only the last commit.

### The piece's README

Each piece has a README with the question it answers, how to run it and what
we found.

- A new piece without one: **must fix**.
- A change that makes the README wrong (a command, a flag, an output path, a
  finding): **must fix**. Say which line is now wrong.
- A change that found something new and did not write it down: **worth a
  look**.
- If the change adds or moves a piece, the Layout in `CLAUDE.md` follows.

### Tests

- Run the unit tests of every piece the change touches, with the commands of
  `.github/workflows/tests.yml`. A failure is **must fix**: quote the failing
  test and its message.
- A piece with no unit tests (check the workflow, don't assume): say "no unit
  tests for `<piece>`", never "tests pass". Say how the change was checked by
  hand if the pull request tells.
- New behaviour without a test, in a piece that has tests: **worth a look**.
- If a tool is missing (`ffmpeg`, `c2patool`, `threefive`), say which tests
  could not run. Don't count them as passed.

### The pull request's description

Only when reviewing a pull request. `CONTRIBUTING.md` asks for what changed,
why, how to test it, standards references if any, and limitations. A missing
part is **worth a look**. For a piece with no unit tests, "how to test" is the
only record of how the change was checked: say what it leaves untested.

### English

Code, comments, docs and commit messages are in English. Text shown to a
viewer of the demo is the one exception, if the ticket asks for it.

## 3. Bugs

Run the built-in `/code-review` on the same change and keep its findings
apart from the project's checks. If it is not available, read the diff for
bugs yourself and say that you did.

Design and structure are not part of this review.

## 4. Report

Short, in this order. Leave out a group that is empty.

1. **Must fix**: each with file and line, the rule it breaks, and the fix.
2. **Worth a look**: questions and things that may be fine.
3. **Bugs** from `/code-review`.
4. **Checked and ok**: one line naming the checks that passed, and one line
   for what could not be checked.

End with one sentence: ready for a pull request (or to merge), or not yet.

This skill only reports. Fix what it found, or post the findings as comments
on the pull request, only when the user asks for it.
