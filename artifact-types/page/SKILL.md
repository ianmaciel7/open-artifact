---
name: page
description: >-
  Make a free page: one complete HTML document you write yourself, kept as index.html in the artifact's folder
  with any files it needs beside it, opened as a live local page the person can use and comment on. The page can
  keep a small shared database, store files people add, hand the viewer a file to save, know who is viewing and
  talk to other open views, through the runtime capabilities you declare with the capabilities argument of
  Artifact publish. Use for a small interactive thing no other type fits: a widget or tool, a calculator, a mini
  game, an explainer page, a poll, checklist or sign-up sheet that remembers what people do on it. Not for a
  slide deck, a design to iterate on, a dashboard from data, a document, a spreadsheet or a film: those have types
  of their own.
---

# Page

A page artifact is a folder, `<root>`, whose `index.html` is the page: a whole HTML document, written by you. Files
next to it (`app.js`, `style.css`, `images/logo.svg`) are served beside it, by relative URL. Nothing else is needed:
no build step, no framework, no template. Open Artifacts injects its runtime first in the page's `<head>`, so the page
finds `window.openArtifacts` ready when its own scripts run (`window.claude` is the same object, for a page written for
claude.ai, and so is `window.openArtifact`, the name before the rename).

Say "your page" to the person (or the word they use: tool, game, widget), and refer to it by its title, never by ids
or folders.

## Before you build

Ask at most one round per request, counting any question already asked, and only when the answer would change the
result and you cannot read it from the request, the files or a sensible default: at most 3 questions, your
recommended answer first. Do not ask when the request is small and clear, when the person said "you decide", when
the artifact already exists and the request is a change to it, or when nobody is there to answer. Then build, and if
you had to choose, say in one line what you chose and why.

## Make one

1. **Create it**, declaring what the page will use:

   ```json
   Artifact {"action": "publish", "type_url": "open-artifacts://type/page", "title": "Team lunch poll",
             "capabilities": {"db": true}, "open": "after_first_write"}
   ```

   The result gives the folder (`root`). Until `index.html` exists, the page shows a quiet empty state.

2. **Write `index.html`** (and any files beside it) into `root`, with your own file tools, or with
   `Artifact {"action": "publish", "url": "<url>", "files": {"index.html": "<!doctype html>…"}}`. Open views reload
   when the file changes.

3. **Give it a `<title>`.** The page's title is the artifact's title, in the library and the page's top bar: a
   short, specific name ("Team lunch poll"), not a category and not a sentence.

4. **Look at it once, then hand it over.** When you can look at images, take a picture of the page as it draws:

   ```json
   Artifact {"action": "call", "url": "<url>", "name": "snapshot", "args": {"width": 400, "height": 900, "scheme": "dark"}}
   ```

   The answer's `image` is the path of a PNG. `width` (320 to 3840, default 1440), `height` (240 to 2160, default
   900) and `scheme` (`light`, the default, or `dark`) are all optional: one narrow picture and one in the other
   scheme catch most of what goes wrong (clipped text, a sideways scroll, a colour that vanishes). With the picture
   come `outline`, the page's landmarks in that view (place, size, type style, words), and `problems`, what a person
   would see is wrong: script errors, sideways scrolling, text cut off by its box. Fix every problem it lists. The snapshot only
   reads: a page that writes when it loads shows that write refused in the picture, and nothing is stored. A page
   that has not drawn within 8 seconds is pictured with its "did not start" card. It needs Chrome, Chromium or Edge
   on this computer (`unsupported` otherwise: then ask the person to look).

   On a hosted server (you reach Open Artifacts through a remote MCP address and have no folder) the server takes no
   pictures: the answer has no `image`, `outline` or `problems`, only `page_url`, a read-only address of the page that
   stops working at `expires_at`, and the `width`, `height` and `scheme` to open it with. Open `page_url` with your
   browser tool and look at it there. The page runs as an anonymous viewer that only reads: a write it tries is
   refused, and what its rules keep to editors, the owner or one person is missing, so do not report those as faults.
   Only the page's owner and editors get an address (`not_granted` otherwise). Keep `page_url` to yourself: give the
   person `view_url`. A page has no `check` action: with no browser tool, read the files and run `info` instead, and
   tell the person you did not look at the page. An address alone is not a look.

   A page that stores things: read back once what it wrote (`ArtifactData` `list`).
   `Artifact {"action": "call", "url": "<url>", "name": "info"}` lists the files the page has and what it declares.
   Fix what is visibly broken, in one pass, not a loop. Then tell the person in a line what you tried and what you
   could not.

## Edit an existing Page incrementally

- Read the current file manifest and only the relevant source files/regions (plus affected dependencies). Use stable
  identifiers from the selection or comment; confirm the artifact, base hash and target before changing. Do not replace
  all of index.html for a single text, color or component change. When using files publish, send only changed files,
  use their exact if_match hashes and preserve unrelated bytes, data, comments, capabilities and history.
- Explain the scope if shared styling, structure or JavaScript affects other regions. Never assume matching CSS
  selector is unique. A local patch is not proof of a local rendered change; inspect and compare the same state.
- The experimental #389 draft patch primitive is **not** a hosted MCP action or a replacement for publish. Only in a
  separate authorized sandboxed preview may a supported, complete inert operation (leaf text/hex color on a stable
  target) apply without reloading; reject unknown operations, scripts, ambiguous targets and stale versions.
  The static preview host accepts only reviewed inert body fragments with explicit unique data-oa-edit-id targets; it refuses scripts, external assets, unsupported elements and ambiguous targets. It is not a live Page and is not wired to user or agent actions. Show applied/rejected/cancelled states. Draft confirmation/cancel must be explicit. Until a real draft capability is
  advertised, do not call invented tools or claim hot updates: the existing Page publish/reload contract remains.
- Document the actual scope and keep preview, committed version, history/Undo and user review distinct. Reuse
  the domain-native actions for other artifact types. Measure first usable update and total completion separately;
  preserve input, focus, scroll and reduced-motion behavior, report untested runtime/host cases.

References: [Figma Make engineering](https://www.figma.com/blog/how-we-brought-code-to-the-figma-platform/),
[Figma MCP selection context](https://developers.figma.com/docs/figma-mcp-server/trigger-specific-tools/),
[Claude Artifacts](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them),
[Agentation AFS](https://www.agentation.com/schema). These support the workflow, not an assertion of identical implementation.

## Design it

Nothing styles a page for you: what you leave undecided shows as a browser default. Before you write `index.html`,
read `artifact-type/reference/design.md`. The short form:

- The person's words first, then a design system or styles already in their project, then your own choices.
- Start from the subject, with its real content. Never placeholder text; examples are marked as examples.
- Put the design at the top of `<style>` as tokens on `:root` (colours, type, spacing), with a dark set under
  `@media (prefers-color-scheme: dark)`, and build every rule from them. Give `body` an explicit background.
- System font stacks, or font files beside the page. It works from about 360px wide and never scrolls sideways.
- Everything is visible when the page has loaded. A tool opens ready to work, with designed loading, empty and
  cannot-save states.
- Quiet by default: one bold idea at most, and only where the request calls for it.

Before a flow, an architecture or a comparison drawn in the page, read `artifact-type/reference/diagrams.md`.
Before a chart or a number tile, read `artifact-type/reference/charts.md`.

## Declare capabilities, then use them

Capabilities are never written in the page. You declare them with the `capabilities` argument of `Artifact`
`publish`, on create or on a later write (a write may carry `capabilities` alone, with no files):

| `capabilities` | Means |
| --- | --- |
| left out | Keep the current declaration. |
| `{}` | Declare none: the page keeps only `artifact` and `permissions`. People can still comment on it. |
| `{"db": true, "assets": true}` | This is the whole set from now on (it replaces the previous one). |

People can comment on every page: the Comments button is there without declaring anything. Declare `"comments": true`
only when the page's own script uses the threads, and `"comments": false` only when the person wants no comments.

A value is `true` or an object of options. Open views reload with the new set. The declaration lives in the
artifact's record and its `.artifact.json`; a page cannot change it, not even by replacing its own `index.html`.

In the page, ask for each one with `use`, and handle `null` (not declared, or not available here):

```html
<script>
  (async () => {
    const db = await window.openArtifacts.use('db');
    if (!db) return showOffline();
    const votes = db.collection('votes');
    votes.onSnapshot((snap) => render(snap.docs.map((d) => d.data())));
    document.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      votes.add({ choice: e.target.choice.value, at: Date.now() });
    };
  })();
</script>
```

What each capability does here, and what does not work on this computer, is in
`artifact-type/reference/capabilities.md`. Read it before you use one. In short:

- **Work here:** `db`, `artifact`, `assets`, `downloads`, `comments`, `user`, `room`, `permissions`, `network`,
  `sample` and `mcp`.
- **`sample`** asks one of the person's model sources to write (`await sample(prompt, { onText, signal })`,
  `sample.json(…)`, page `tools`, and `images` when declared as `{"sample": {"images": true}}`). The person allows each
  page first, in a dialog the first call opens; until then, or after "Not this page", calls reject `not_granted`, so the
  page must say a model is needed and still work without one. `permissions.state('sample')` tells without asking,
  `permissions.request('sample')` asks ahead of a call, `permissions.manage()` opens the person's AI models panel.
  On a site it uses each viewer's own key, so a viewer with none is asked to add one, and a site may turn it off
  (`tools_unavailable`): handle `not_granted` and an unavailable model as normal outcomes.
- **`mcp`** calls tools of the person's connectors, declared tool by tool:
  `{"mcp": {"servers": [{"server": "github", "tools": ["search_issues"]}]}}` (`host:<name>` for one an agent app
  lends; `"mcp": true` alone declares nothing, and every call answers `server_not_connected`). `mcp.callTool(server,
  tool, input)` resolves the answer with its `payload`, `mcp.server('github').search_issues(input)` the `payload`
  alone; `listTools`, `describeTool`, `watchTool` (polls, never asks) and `invalidate` are there too. The person allows
  each connector for this artifact on its first call, and confirms each call of a tool not marked read-only, so handle
  `not_granted`, `server_not_found`, `needs_reauth` and `rate_limited` as outcomes the page shows. The confirmation
  shows the whole arguments, so arguments over 64 KB reject `bad_request` (send less). `permissions.state('mcp:github')`
  tells without asking. On a site every call answers `server_not_connected`.
- **Declared, but only answer with an error here:** `tts` and `paste` (`capability_disabled`). Write the page so it
  still works without them.
- **`dev`** is no capability of the page (`use('dev')` gives `null`): `{"dev": true}` turns on the Dev panel of the
  page's frame for this artifact. The artifact's owner then gets a Dev button (in the top bar) that lists the open
  questions kept in the `duvidas` collection (documents with a question `q` and no `answer`: a `false` or `0` answer
  counts, a blank one does not), on this computer and on a site; with `db` declared too, the owner answers them there (`answer` and `answeredAt` are
  written). A document with `kind: "recado"` is a message that only needs an acknowledgement: the owner answers
  *Pode seguir*, *Não* or *Depois*. In its Comentários tab, or right on the page, the owner writes what is wrong with it, as documents of `dev_notes`: read them, and
  mark each `status: "seen"` with a one-line `understood`, then `"fixing"`, then `"fixed"` with `done`
  (`artifact-type/reference/capabilities.md`). Before you mark a note `fixed`, write a question there, or your work in its Andamento tab
  (`andamento`, `meta/leitura`), read that file's `dev` section. Nobody else sees it, nor does the owner on a site
  while the artifact is public or shared by a link. Declare it only when the person asks for the Dev panel.
- **Anything else** is unknown here: `use()` gives `null`.

## Where things go

- `<root>/index.html`: the page. `<root>/<anything>`: files it loads by relative URL.
- `<root>/db/`: the page's database (`db`), one JSON file per document. Read and write it with `ArtifactData`, or
  from the page; do not edit it by hand while the page is open.
- `<root>/_blobs/`: files people upload through `assets`.
- `<root>/comments.json`: the comment threads people leave on the page; answer them with `ArtifactComments`.
- `<root>/_tasks.json`: the artifact's tasks and their history, written only by the server. Read and change them with
  `ArtifactComments` (`task_list`, `task_create`, `task_comment`, `task_finish`, `task_reopen`).
- `.artifact.json`, names starting with `.` or `_`, `db/`, `history/` and `comments.json` belong to Open Artifacts:
  never write them yourself.
- `<root>/history/`: on this computer, each `Artifact publish` keeps a version of the page's files (never `db/`).
  Asked to undo or go back: `open-artifacts history <root>` lists them, `open-artifacts history <root> show <n>
  <path>` prints a file as version `n` left it, and `open-artifacts history <root> restore <n> [path…]` brings it back
  as a new version. A hosted site keeps no versions of a page.

## Rules for the page

- Do not use Alt+I as a shortcut of the page: it is reserved on every page (it turns on inspect mode, which shows the
  person each element's name, size and distances), and outside a text field the page never receives it. Alt+C is
  reserved the same way (comment mode) unless the page declares `comments: false`. While the person inspects, G and Esc outside a text field
  are taken too; a page that handles Esc itself calls `preventDefault()`.
- One self-contained document. Inline your CSS and scripts, or put them in files beside it. Scripts and fonts from a
  CDN may not load: the page runs on its own origin, a site that hosts it loads them only from the CDNs its operator
  allows, and the person may be offline. A write's `notes` name what an HTML file loads from other sites and which
  addresses have no exact version: pin `name@1.2.3`, or ship a licensed copy beside the page. On a site (hosted MCP),
  they also name the CDNs the site allows and the origins that are not among them (a plain `http://` one never
  loads on a site). They read the HTML as
  text, so they are a hint, not a check: a version in an address does not vouch for the bytes, and code that loads
  more at run time is not seen.
- The page can replace itself: `(await window.openArtifacts.use('artifact')).publish(html)` writes a new `index.html`, as long
  as nobody changed the page since this view loaded it (otherwise it is refused with `conflict`). Every open view then
  reloads, this one too. `publish({"notes.txt": "…"})` writes other files and leaves the view running.
- `openArtifacts` is a taken global name: a top-level `const`, `let`, `class` or `function openArtifacts` in a classic script is a SyntaxError.
- Keep state that must last or be shared in `db`, not in `localStorage` (which stays in one browser, and can be
  empty or refuse). `localStorage` is for one reader's conveniences (a remembered tab, a draft): wrap it in
  `try`/`catch`, and let the page work without it.
- Pages on this computer are private to the person until they share them. A page can go to a site (Node or Cloudflare) the person
  publishes it to (`open-artifacts publish`, the Share panel): there each viewer gets the level their role gives, and
  `db` rules decide who writes what. A site that does not run pages refuses it with `unsupported`: say so.
- Never make a page that impersonates a real person or organization, or one that collects passwords or payment
  details.
