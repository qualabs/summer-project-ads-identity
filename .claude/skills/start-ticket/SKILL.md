---
name: start-ticket
description: Start work on a ticket of the Ads-Identity Asana project. Reads the ticket, drafts its description or splits it into child tickets when it is too thin or too big to start, reads the contracts and the README of the piece, proposes a plan and, once it is approved, creates a git worktree on a new branch cut from main and carries the ticket to a pull request. Use when the user runs /start-ticket, or says they are picking up, starting or taking a ticket ("arranco con el ticket X", "agarro el ticket de…", "start the ticket about…").
argument-hint: "[Asana task link | words from the ticket name]"
---

# Start a ticket

Takes one ticket from the **Ads-Identity** Asana project from "backlog" to a
plan the user has approved. Then, in its own worktree, carries it to a pull
request against `main`. A ticket that is not ready to start is first written
up or split in Asana, with the user's OK.

The ticket to start: `$ARGUMENTS`

## 1. Find the ticket

Asana tickets in this project have no short number, so the argument is one of:

- **A task link** (`https://app.asana.com/…/task/<gid>`): read that task.
- **Words from its name** (`tampered option`): search the tasks of the
  Ads-Identity project. One match: use it. Several: list them and ask which.
- **Nothing**: list the incomplete tasks of the "backlog" section, the user's
  own first, and ask which one.

Find the project and its sections by name ("Ads-Identity", "backlog",
"in progress", "in review"). Don't write their IDs in the repository.

Read the whole ticket: description, subtasks, comments, and the parent epic if
it has one. If the Asana connector is not available, say so and ask the user to
paste the ticket; skip the Asana updates below and tell them which ones to make
by hand.

Stop and ask before going on if the ticket is already "in progress" or assigned
to someone else.

## 2. Check the ticket is ready to start

A ticket is ready when it says, in its own words or under any headings:

- **The goal**: what changes and why, in a sentence or two.
- **Done when**: two to four points someone can check.
- **The piece it touches** (`player/`, `infra/`, …), or enough to tell.

and it is small enough for one pull request. If it is ready, go to step 3.

If it is not, don't start it. Write no plan and no code. Say what is
missing in one or two lines, then do one of these:

### The ticket is too thin

It has only a title, or no "done when".

1. Read the code and the READMEs the title points to, so the draft is about
   what the repository holds today, not a guess.
2. Draft the description: **Goal**, **What changes**, **To decide** (only if
   something is the team's call) and **Done when**. No implementation steps:
   those belong to the plan of step 4.
3. Put what you cannot know as questions to the user. Never fill a gap with an
   invented requirement.
4. Show the draft and wait for the user's OK. Then write it to the ticket in
   Asana. Keep what the ticket already said: add to its description, don't
   replace it.

### The ticket is too big

It is an epic, or it holds several changes that could each be merged alone.

1. Read the epic, the subtasks it already has, and the code, so the split
   leaves out what is done.
2. Propose the child tickets: each one a change that fits one pull request,
   with its own goal and "done when", in the order they should be done, and
   which ones depend on another.
3. Show the list and wait for the user's OK. Then create them in Asana as
   subtasks of the epic, also in the "backlog" section of the project, with
   no assignee. Leave the epic itself where it is.
4. Ask which child to start, and go on with that one from step 3.

In both cases the ticket in Asana is the record: what the user explains in the
conversation goes into the ticket, so the next person finds it there.

## 3. Read before planning

Nothing is created yet, so read from the user's checkout. It may be on
another branch: run `git fetch origin` and read the files as they are on
`origin/main` (`git show origin/main:<path>`) when they differ.

- `CLAUDE.md` and `CONTRACTS.md`.
- The README of every piece the ticket touches, and that piece's tests.
- The code the change will modify.

## 4. Propose a plan and wait

Write the plan in the conversation, short:

- What the ticket asks for, in one or two sentences.
- The files to change and what changes in each.
- The tests to add or update.
- Whether it changes a format in `CONTRACTS.md`. If it does, say so first: a
  format changes only when the user asks for it.
- What is not clear in the ticket, as questions.

If `.claude/skills/` has `ub-mode` and the ticket changes code, read it now:
the plan follows its "First Make it Work". Say what can be taken out before
anything is added, get the data shape right before the logic, and split the
work into small units that are checked one by one, each with its test first.

**Wait for the user's OK. Write no code before it.**

If the user does not approve, change the plan or stop. Nothing was created,
so there is nothing to clean up.

## 5. Create the worktree

Only once the user approved the plan. First move the ticket to "in progress"
and assign it to the user if it has no assignee.

Each ticket gets its own folder and branch, so two tickets can be in progress
without touching each other.

1. Pick the branch name: `<type>/<short-slug>`, with the type from the ticket
   (`feat`, `fix`, `docs`, `chore`, `poc`) and a slug of two to four words from
   its name. Example: `feat/ssai-tampered-option`.
2. Cut it from the current `main`, never from the branch the user is on:

   ```bash
   git fetch origin
   git worktree add .claude/worktrees/<short-slug> -b <type>/<short-slug> --no-track origin/main
   ```

   If the branch or the folder already exists, the ticket was started before:
   show what is there and ask whether to continue it.
3. Work only inside that folder from here on. Leave the user's current checkout
   and its uncommitted changes as they are.

A new worktree has only what is in git. What is local is handled like this:

- **`media_src/`** (the signed mezzanine, read only): link it from the main
  checkout if the ticket needs it. The main checkout is the first line of
  `git worktree list`.

  ```bash
  ln -s <main checkout>/media_src media_src
  ```

- **`out/`** (written by the pipeline): don't link it, or two tickets would
  overwrite each other's output. Regenerate what the ticket needs with the
  piece's own script, or copy it from the main checkout.
- **Terraform**: run `terraform init` in `infra/` of the worktree before any
  plan. The state is remote, so nothing else is needed.

If the main checkout has no `media_src/` or `out/`, say so; don't invent media.

## 6. Implement

Follow the rules in `CLAUDE.md`. The ones that are easy to miss:

- HAND IDs come only from the C2PA manifest: placeholders (`10.23/AAAA-…`) in
  code, tests and docs.
- A changed format comes with `CONTRACTS.md` updated in the same commit.
- No media, real people's data or credentials in a commit.
- Update the README of the piece: how to run it and what we found.
- Run the piece's unit tests, and every test the change could affect.

If `.claude/skills/` has `ub-mode`, follow all of it while writing the code.
Two limits, which hold over what it says:

- **The ticket sets the scope.** A redesign bigger than the ticket is proposed
  to the user, not done.
- **The formats in `CONTRACTS.md` stay as they are**, even when a better data
  shape is in sight. Say so and leave it to the user.

Commit as you go, on the ticket's branch: small commits in order, each one
saying why, what changed and how it was checked. The branch is local and the
ticket's own, so a commit there needs no question. Nothing is pushed yet.

## 7. Review and open the pull request

1. Review the diff: the project's review skill if `.claude/skills/` has one,
   `/code-review` if not. Fix what it finds.
2. Show the user the result and the commits, and ask before pushing. Pushing
   and opening the pull request are what leave this machine: never without
   the user's OK.
3. Open the pull request against `main`, with what `CONTRIBUTING.md` asks for
   (what, why, how to test, standards references, limitations) and the link to
   the Asana ticket. If `ub-mode` was followed, put the summary of its log
   there, and name the quality tools it asks for (`crapper`, `dryer`,
   `mutator`) that are not installed: those parts were not done, don't count
   them as passed.
4. Move the ticket to "in review" and add the pull request link as a comment.

A merge to `main` is the user's decision, never part of this skill.

## When the ticket is done

After the pull request is merged, remove the worktree and the local branch:

```bash
git worktree remove .claude/worktrees/<short-slug>
git branch -d <type>/<short-slug>
```
