# Contributing Guide

Thank you for your interest in contributing!
This project explores how talent identity can travel with the video: carrying
HAND IDs (the persistent identifiers for people and their likenesses) from the
ad creative, through the stream, to the ad decision. It is part of
MonteVIDEO Summer Projects 2027.

We welcome contributions of all kinds. You don't need to write code to help:

-   **Code:** proofs of concept, test streams, tooling, code reviews.
-   **Standards knowledge:** SCTE-35, HLS, DASH, SVTA2053, C2PA, ad decisioning.
-   **Operational experience:** where metadata gets lost in real workflows
    (packaging, SSAI, players, ad servers).
-   **Documentation:** implementation guidelines, findings, diagrams.

------------------------------------------------------------------------

## 🧑‍💻 How to Contribute Code

Follow this standard GitHub workflow:

#### 1. Fork the repository

#### 2. Clone your fork

#### 3. Create a feature branch

-   Examples:
    -   `poc/ssai-id-survival`
    -   `feat/scte35-mpu-upid`
    -   `docs/svta2053-mapping`
    -   `fix/daterange-parser`

#### 4. Set up your environment

Each proof of concept lives in its own folder with a README that explains:

-   The question it answers (for example: *does the HAND ID survive SSAI stitching?*)
-   How to set it up and run it
-   What we found

Follow the setup steps in the README of the folder you're working on.

The tickets are the issues of this repository, and the board is its GitHub
Project (Backlog, In progress, In review, Ready to deploy, Done, Blocked).
Issues are public: what the rules above keep out of a commit stays out of an
issue too. A pull request names its ticket with a line `Ticket: #N`, not
`Closes #N`: the ticket is closed when a version with it is deployed
(`/release`), not on the merge.

If you work with Claude Code, `/start-ticket` does steps 3 and 4 for a ticket
of the board: it reads the contracts and the README of the piece,
proposes a plan and, once you approve it, creates a worktree on a new branch
cut from `main` (`.claude/skills/start-ticket/`).

`/ub-mode` (`.claude/skills/ub-mode/`) asks for three quality tools by Uncle
Bob: [crapper](https://github.com/unclebob/crapper) (complexity and coverage
per function), [dryer](https://github.com/unclebob/dryer) (duplicated code)
and [mutator](https://github.com/unclebob/mutator) (mutation testing). They
are optional: without them the skill still applies, and says those parts were
not done. To install them, with Python 3.11 or later:

```bash
python .claude/skills/ub-mode/install_tools.py
```

It clones the three next to this repository (`../crapper`, `../dryer`,
`../mutator`; mutator needs `../crapper`), at the commits this repository was
checked with (pinned in the script), creates each one's virtualenv the same
way on macOS, Linux and Windows, and prints how to run them. Run from a
worktree, it still puts them next to the main checkout. `--update` moves them
to their latest commit, on purpose. Their own scripts
(`../crapper/crapper`, …) also work on macOS and Linux, not on Windows: they
expect `.venv/bin/python`.

Run the tools from the root of this repository, for example
`../crapper/.venv/bin/python -m crapper --no-coverage`
(`..\crapper\.venv\Scripts\python -m crapper --no-coverage` on Windows). They
write to `.metrics/`, which is not committed.

Start with `crapper --no-coverage` and `dryer`, which take seconds. `mutator`
runs the tests once per mutation: give it one file (`mutator player/svta2053.js`),
or `--scan` to list what it would change without running anything.

#### 5. Make your changes

-   Write clear, modular code.
-   **Use only synthetic test identities and test HAND IDs.** Never commit real
    people's personal data, images, voices or likenesses.
-   Never commit API keys or credentials.

#### 6. Push your branch

#### 7. Open a Pull Request (PR) with:

- **What** you changed
- **Why** the change is needed (link the PoC question or Issue it relates to)
- **How** to test it
- **Standards references**, if any (e.g. SCTE-35 section, HLS tag, SVTA2053)
- Any **limitations** or **future improvements**

A maintainer will review your PR and provide feedback.

------------------------------------------------------------------------

## 🐛 Reporting Issues and Proposing Ideas

If you find a bug, open an Issue and include:
- Steps to reproduce
- Expected vs actual behavior
- Logs, manifests, SCTE-35 payloads or sample streams if relevant

Questions about the specs, or ideas for new PoCs, are welcome as Issues too.

------------------------------------------------------------------------

## 💬 Join the Community

-   **Discord:** join the video-dev server at https://video-dev.org/discord and
    find us in the *MonteVIDEO Tech Summer Camp* section:
    -   `#project-2027-identity`: this project
    -   `#projects-2027-general`: questions about Summer Projects
    -   `projects-2027-hangout`: voice channel, jump in if you see people there
-   **Weekly sync:** Thursdays, 12:00 Uruguay / 10:00 ET / 16:00 CET.
    Ask in `#project-2027-identity` for the meeting link.

------------------------------------------------------------------------

## 🤝 Code of Conduct

Always communicate with professionalism, kindness, and a spirit of collaboration.
Let's build a positive, respectful, and collaborative community together.

------------------------------------------------------------------------

## 📄 License

This project is licensed under the Apache License 2.0. By contributing, you
agree that your contributions fall under this license.
