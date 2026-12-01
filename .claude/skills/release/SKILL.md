---
name: release
description: Release a version of the Ads-Identity demo. Checks main is green, lists the pull requests and Asana tickets that go out, proposes the version number, and after an OK pushes the tag vX.Y.Z on main (which deploys), waits for the Deploy run and moves those tickets to "done". With an existing tag it only reconciles that version's tickets. Use when the user runs /release, or says they want to release, publish, tag or deploy a version ("sacá una versión", "hagamos el release", "tagueá v0.2.0", "publicá lo que hay en main").
argument-hint: "[vX.Y.Z of a tag already pushed, to reconcile it] [--dry-run]"
---

# Release a version

Pushing a tag `vX.Y.Z` on a commit of `main` is what deploys the demo
(`.github/workflows/deploy.yml`, and "Releasing a version" in
`infra/README.md`). This skill does that push the same way every time, and
then moves the Asana tickets that went out with it to "done".

Arguments: `$ARGUMENTS`

- **Nothing**: release what is on `main` now (steps 1 to 7).
- **A tag that already exists** (`v0.1.0`): don't tag anything. Reconcile that
  version: find its Deploy run and its tickets, and do step 7 (see
  "Reconciling a tag").
- **`--dry-run`**, with or without a tag: do everything up to the OK, or up to
  the result of the run, and say what would be tagged and moved. Push nothing,
  move nothing.

Never, in any mode: push a tag without the user's OK in this conversation,
merge a pull request, delete or move a tag that was pushed, or move a ticket
when the deploy did not succeed.

## Reading GitHub

The repository is public, so its runs, pull requests and tags can be read
without a token. Use `gh` if it is installed and logged in; otherwise the REST
API with `curl` (`https://api.github.com/repos/<owner>/<name>/…`, owner and
name from `git remote get-url origin`). Without a token the API allows 60
requests an hour: don't poll faster than once a minute.

What this skill reads:

| What | `gh` | REST |
|---|---|---|
| The runs of a commit | `gh run list --commit <sha>` | `actions/runs?head_sha=<sha>` |
| The Deploy runs | `gh run list --workflow deploy.yml` | `actions/workflows/deploy.yml/runs` |
| The steps of a run | `gh run view <id>` | `actions/runs/<id>/jobs` |
| A pull request | `gh pr view <n> --json title,body,url` | `pulls/<n>` |

## 1. Check main

```bash
git fetch origin --tags
```

Work on `origin/main`, whatever branch the checkout is on. Its tip is the
commit to release: write down its SHA now and use that SHA from here on, so a
merge that lands while the skill runs does not go out unseen.

- **Tests**: the last "Tests" run of that SHA must have succeeded. A commit
  that changed only `.md` files has no Tests run (`tests.yml` ignores them):
  then take the latest run on `main` and say which commit it covered. A run
  still in progress: wait for it. Failed: stop and show which step failed.
- **Nothing new**: if the last version tag already points at that SHA, there
  is nothing to release. Say so and stop.

## 2. What goes out

The last version is the newest tag reachable from `main` with the shape
`vX.Y.Z`:

```bash
git describe --tags --abbrev=0 --match "v[0-9]*.[0-9]*.[0-9]*" <sha>
```

No tag yet: this is the first version. Everything on `main` goes out, and the
whole history is not a useful list: take the tickets from "ready to deploy"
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
   Asana task links (`https://app.asana.com/…/task/<gid>`; the start-ticket
   skill puts one in every pull request it opens).
2. **From Asana**: the incomplete tasks of the "ready to deploy" section of the
   Ads-Identity project.

Find the project and its sections by name ("Ads-Identity", "in review",
"ready to deploy", "done"). Don't write their IDs in the repository. If the
Asana connector is not available, say so: the release can still go out, and
step 7 then lists the tickets for the user to move by hand.

The tickets that go out are the ones linked from the pull requests, in
whatever section they are ("in review" or "ready to deploy": nobody has to move
them on a merge). Show apart, and leave where they are unless the user says
otherwise:

- tickets a pull request links as context, not because it finishes them:
  an epic (a ticket with subtasks), or a ticket with a subtask still open.
  A pull request that does one part of a ticket links it too, and marking it
  done would be wrong;
- tickets in "ready to deploy" that no pull request of this version links;
- pull requests with no Asana link.

A ticket already complete (moved by hand) is listed as such and not touched.

## 3. Propose the version

From the last tag, following "Releasing a version" in `infra/README.md`:

- a new **MINOR** (`v0.2.0` → `v0.3.0`, PATCH back to 0) when something new
  to show goes out: a `feat` pull request, a phase, the weekly demo;
- a new **PATCH** (`v0.2.0` → `v0.2.1`) when only fixes go out;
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
- the tickets that will move to "done", and the two lists apart from step 2;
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
- Ticket name (Asana link)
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

1. move it to the "done" section and mark it complete;
2. add a comment: `Released in vX.Y.Z: <tag link> (deploy: <run link>)`.

Then say what moved, how long the deploy took, and suggest opening the
published player to check it.

**The run failed or was cancelled**: move no ticket. Show the job and step
that failed and the run link. The tag stays: a deploy ran on it, so the number
is not reused ("A tag on the wrong commit"). The way out is the user's call,
usually one of:

- the failure was outside the code (an AWS hiccup): re-run the failed jobs of
  that run, then reconcile the tag (`/release vX.Y.Z`);
- the code: fix it on `main` and release the next PATCH.

## Reconciling a tag

`/release vX.Y.Z` with a tag that already exists, for a tag pushed by hand or a
run that was re-run:

1. Check the tag exists on `origin` and points to a commit of `main`.
2. Its tickets: step 2, between the version tag before it and this one
   (`git describe --tags --abbrev=0 --match "v[0-9]*.[0-9]*.[0-9]*" vX.Y.Z^`).
   If there is none, this was the first version: as in step 2, only "ready
   to deploy" counts, and if that section is empty there is nothing to move.
   Say so and stop after showing the run.
3. Its Deploy run: the latest one for that tag (a re-run, or a run by hand with
   the tag as the ref, counts).
4. Show the tickets and the run's result, and wait for the OK.
5. Step 7.

With `--dry-run`, show what step 7 would do and stop. That is also how to
check the failure path without breaking a deploy: point it at a tag whose
Deploy run failed.
