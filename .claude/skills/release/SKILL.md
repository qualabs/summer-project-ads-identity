---
name: release
description: Release a version of the Ads-Identity demo. Checks main is green, lists the pull requests and the tickets (GitHub issues) that go out, proposes the version number, and after an OK pushes the tag vX.Y.Z on main (which deploys), waits for the Deploy run, closes those tickets and moves them to "Done". With an existing tag it only reconciles that version's tickets. Use when the user runs /release, or says they want to release, publish, tag or deploy a version ("sacá una versión", "hagamos el release", "tagueá v0.2.0", "publicá lo que hay en main").
argument-hint: "[vX.Y.Z of a tag already pushed, to reconcile it] [--dry-run]"
---

# Release a version

Pushing a tag `vX.Y.Z` on a commit of `main` is what deploys the demo
(`.github/workflows/deploy.yml`, and "Releasing a version" in
`infra/README.md`). This skill does that push the same way every time, and
then closes the tickets that went out with it and moves them to "Done".

A ticket is a GitHub issue of this repository; the board is the repository's
GitHub Project, read and moved with `.claude/skills/board.py` (see "The
tickets and the board" in the start-ticket skill).

Arguments: `$ARGUMENTS`

- **Nothing**: release what is on `main` now (steps 1 to 7).
- **A tag that already exists** (`v0.1.0`): don't tag anything. Reconcile that
  version: find its Deploy run and its tickets, and do step 7 (see
  "Reconciling a tag").
- **`--dry-run`**: push nothing, move nothing, comment nothing. Without a tag,
  do steps 1 to 4 and stop where the OK would be asked, saying what would be
  tagged and moved. With a tag, reconcile it up to the run's result and say
  what step 7 would do.

Never, in any mode: push a tag without the user's OK in this conversation,
merge a pull request, delete or move a tag that was pushed, or close or move
a ticket when the deploy did not succeed.

## Reading GitHub

The repository is public, so its runs, pull requests and issues can be read
without a token. Use `gh` if it is installed and logged in; otherwise the REST API with
`curl` (`https://api.github.com/repos/<owner>/<name>/…`, owner and name from
`git remote get-url origin`), reading the JSON with Python (`python -c` with
`json`; the repository already needs Python). Without a token the API allows
60 requests an hour: don't poll faster than once a minute. Tags are read with
git, not the API. Closing an issue and moving it on the board do need `gh`,
logged in with the `project` scope (`gh auth refresh -s project`). Without
it the release can still go out: step 7 then lists the tickets for the user
to close and move by hand.

What this skill reads:

| What | `gh` | REST, or git |
|---|---|---|
| The Tests run of a commit | `gh run list --workflow tests.yml --commit <sha>` | `actions/workflows/tests.yml/runs?head_sha=<sha>&event=push` |
| The latest Tests run on main | `gh run list --workflow tests.yml --branch main --event push -L 1` | `actions/workflows/tests.yml/runs?branch=main&event=push&per_page=1` |
| The Deploy runs | `gh run list --workflow deploy.yml` | `actions/workflows/deploy.yml/runs` |
| The steps of a run | `gh run view <id>` | `actions/runs/<id>/jobs` |
| A pull request | `gh pr view <n> --json title,body,url` | `pulls/<n>` |
| An issue | `gh issue view <n> --json number,title,state,labels` | `issues/<n>` (`sub_issues_summary` counts its sub-issues) |
| A column of the board | `python .claude/skills/board.py list "Ready to deploy"` | |
| The commit a tag points to | | `git rev-parse vX.Y.Z^{commit}` |
| The tags on GitHub | | `git ls-remote --tags origin "v*"` |

The tags are annotated: `git rev-parse vX.Y.Z` gives the tag object, not the
commit. Compare commits with `vX.Y.Z^{commit}`.

`actions/runs?head_sha=` returns every workflow of the commit (Deploy too):
use the `tests.yml` endpoint above, or keep only the runs named "Tests".

## 1. Check main

```bash
git fetch origin --tags
```

Work on `origin/main`, whatever branch the checkout is on. Its tip is the
commit to release: write down its SHA now and use that SHA from here on, so a
merge that lands while the skill runs does not go out unseen.

The last version is the newest tag reachable from it with the shape `vX.Y.Z`:

```bash
git describe --tags --abbrev=0 --match "v[0-9]*.[0-9]*.[0-9]*" <sha>
```

It fails when there is no tag yet: then this is the first version.

In this order:

1. **Nothing new**: if the last version's commit (`vX.Y.Z^{commit}`) is the
   SHA, there is nothing to release. Before saying so, check that version
   finished: its Deploy run (step 6) succeeded, and its tickets are not still
   open in "Ready to deploy". If either is not the case, the release was left half
   done: say what is missing and offer `/release vX.Y.Z` to reconcile it.
   Then stop.
2. **Tests**: the "Tests" run of the SHA, event `push`, must have succeeded.
   Before #195, `tests.yml` skipped commits that changed only `.md` files: if
   the SHA has no Tests run, take the latest "Tests" run on `main` (event
   `push`) and say which commit it covered. A run still in progress: wait for it. Failed: stop
   and show which step failed.
3. **Nothing that deploys**: a tag deploys only `infra/` (not `infra/ci/` or
   `infra/vast2sgai/`), `adserver/`, `player/` and `ids.json`; their `.md`
   files don't change the demo. If no other file there changed since the last
   version (`git diff --name-only <last tag>..<sha>`), a release would publish
   the same demo again: say so, list what changed instead (docs, skills,
   workflows), and release only if the user still wants to.

## 2. What goes out

The last version is the one found in step 1.

No tag yet: this is the first version. Everything on `main` goes out, and the
whole history is not a useful list: take the tickets from "Ready to deploy"
only (way 2 below), say so, and let the user add or remove tickets.

**The pull requests** merged since the last tag, from the first-parent history
of `main`:

```bash
git log --first-parent --format="%h %s" <last tag>..<sha>
```

A squash merge ends in `(#N)`; a merge commit says `Merge pull request #N`. A
commit with neither was pushed without a pull request: list it as such.

**The tickets**, two ways, and compare them:

1. **From the pull requests**: read each one's description and take the
   issue of its `Ticket: #N` line (the start-ticket skill puts one in every
   pull request it opens). A pull request from before the tickets moved to
   GitHub has no such line: its issue names it instead
   (`gh issue list --state all --search "\"Pull request: #N\" in:body"`).
2. **From the board**: the open issues of the "Ready to deploy" column.

The tickets that go out are the ones the pull requests name, in whatever
column they are ("In review" or "Ready to deploy": nobody has to move them on
a merge). Show apart, and leave where they are unless the user says otherwise:

- tickets a pull request names as context, not because it finishes them:
  an epic (an issue with sub-issues), or a ticket with a sub-issue still open.
  A pull request that does one part of a ticket names it too, and closing it
  would be wrong;
- tickets in "Ready to deploy" that no pull request of this version names;
- pull requests with no ticket.

A ticket already closed (by hand, or by a closing keyword in a pull request) is
listed as such; step 7 only checks that it is in "Done".

## 3. Propose the version

From the last tag, following "Releasing a version" in `infra/README.md`:

- a new **MINOR** (`v0.2.0` → `v0.3.0`, PATCH back to 0) when the demo shows
  or does something it did not: a new behaviour in `player/`, `adserver/` or
  `infra/`, a phase, the weekly demo. Judge by what the pull requests change,
  not by their titles or branch names;
- a new **PATCH** (`v0.2.0` → `v0.2.1`) when what goes out only fixes what is
  already published;
- **MAJOR** stays 0 while this is a proof of concept. A `v1.0.0` is the user's
  call, never a proposal.

First version, no tag yet: propose `v0.1.0`.

Say why in one line. The user may pick another number: any `vX.Y.Z` that does
not exist yet and is higher than the last one. A lower or reused number is
refused: say why ("A tag on the wrong commit" in `infra/README.md`).

## 4. Show it and wait

One message, then stop until the user answers:

- the version and the commit: SHA, its subject, and that it is the tip of
  `main`;
- the pull requests that go out (number, title);
- the tickets that will be closed and moved to "Done", and the two lists
  apart from step 2;
- the release notes, as they will go in the tag (step 5);
- one line saying that the push deploys: `terraform apply` of `infra/` and the
  player upload.

**Wait for the user's OK. Push nothing before it.** With `--dry-run`, stop
here: nothing to wait for.

## 5. Tag and push

Tag the SHA from step 1, not whatever `main` is by now:

```bash
git tag -a vX.Y.Z <sha> -F <notes file>
git push origin vX.Y.Z
```

The notes, in English like the rest of the repository:

```
vX.Y.Z

Pull requests:
- #N Title
Tickets:
- #N Ticket title
```

If the push is refused, the tag ruleset said no (only the people in its bypass
list may create `v*` tags) or the tag exists: show the message, delete the
local tag (`git tag -d vX.Y.Z`) and stop.

If `gh` is installed and logged in, also create the GitHub Release from the
same notes (`gh release create vX.Y.Z --verify-tag --notes-file <notes file>`).
If not, say so and give the user the notes to paste in Releases.

## 6. Wait for the deploy

Find the Deploy run of the tag: event `push`, its branch (`head_branch`) is
the tag name. It can take a minute to appear. Then wait for it to finish,
checking at most once a minute; with `gh`, `gh run watch <id>` does it.

Don't wait in the foreground for minutes: run the wait in the background and
tell the user meanwhile what is going on (the run's link).

## 7. Move the tickets, or don't

**The run succeeded**: for each ticket of the version,

1. close it with a comment
   (`gh issue close <n> --reason completed --comment "Released in vX.Y.Z: <tag link> (deploy: <run link>)"`);
2. move it to "Done" (`python .claude/skills/board.py move <n> "Done"`).

Then say what moved, how long the deploy took, and suggest opening the
published player to check it.

**The run failed or was cancelled**: close and move no ticket. Show the job and step
that failed and the run link. The tag stays: a deploy ran on it, so the number
is not reused ("A tag on the wrong commit"). The way out is the user's call,
usually one of:

- the failure was outside the code (an AWS hiccup): re-run the failed jobs of
  that run, then reconcile the tag (`/release vX.Y.Z`);
- the code: fix it on `main` and release the next PATCH.

## Reconciling a tag

`/release vX.Y.Z` with a tag that already exists, for a tag pushed by hand or a
run that was re-run:

1. Check the tag exists on `origin` (`git ls-remote --tags origin vX.Y.Z`) and
   that its commit (`vX.Y.Z^{commit}`) is on `main`
   (`git merge-base --is-ancestor <commit> origin/main`).
2. Its tickets: step 2, between the version tag before it and this one
   (`git describe --tags --abbrev=0 --match "v[0-9]*.[0-9]*.[0-9]*" vX.Y.Z^`).
   If there is none, this was the first version: as in step 2, only "Ready
   to deploy" counts, and if that column is empty there is nothing to move.
   Say so and stop after showing the run.
3. Its Deploy run: the latest one for that tag (a re-run, or a run by hand with
   the tag as the ref, counts).
4. Show the tickets and the run's result, and wait for the OK.
5. Step 7.

With `--dry-run`, show what step 7 would do and stop. That is also how to
check the failure path without breaking a deploy: point it at a tag whose
Deploy run failed.
