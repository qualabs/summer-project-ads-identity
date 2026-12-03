# Demo pages

## The question it answers

Where is the page we showed at each demo, so that anyone with the link can
open it afterwards?

## What is here

One folder per demo, named by its date, with the page shown that day as a
single HTML file. `index.html` lists them.

```
demos/
  index.html              the list of demos, newest first
  2026-12-03/index.html   the page shown on 3 December 2026
```

Each page says which demo it is in its title and in its header
("Demo 3 Dec 2026").

## Adding a demo

1. Save the page as `demos/<YYYY-MM-DD>/index.html`. It has to be one HTML
   file: styles and scripts inline, nothing that needs a build.
2. Put the demo's date in its `<title>` and in its header.
3. Add a line for it at the top of the list in `demos/index.html`.
4. Open a pull request. The page goes out with the next version
   (`infra/README.md`, "Releasing a version"): `upload.sh code` copies
   `demos/` to the bucket, and what is no longer here is removed from it.

To look at it before that:

```bash
python3 -m http.server 8090
```

Then open `http://localhost:8090/demos/`.

**Everything here is public** to anyone with the URL. HAND IDs in a page are
placeholders (`10.23/AAAA-…`), as everywhere in this repository; no real
people's data or likenesses (CONTRIBUTING.md).

## Where it is published

`terraform -chdir=infra output -raw demos_url` gives the list. Each page is at
`<CloudFront>/demos/<YYYY-MM-DD>/index.html`. The address needs the
`index.html`: CloudFront does not add it to a folder.

## What we found

- The page of 3 December 2026 was a Claude artifact. Saved as one file it
  needs nothing but Google Fonts, and falls back to the system font without
  them.
- Not seen on the deployed demo yet: `demos/*` is a new public prefix in
  `infra/storage.tf`, applied by the release that carries this folder.
