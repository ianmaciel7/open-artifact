# Export formats by artifact type

**Matrix version:** 2
**Sources reviewed:** 2026-12-23
**Revision audited:** `8944abf7715468182edd0cab99f2cb92e5062745` (main, after #177)

This is the export part of the per-type parity audit
[#135](https://github.com/ianmaciel7/open-artifact/issues/135): for each built-in type, what its editor's **Share →
Export** tab offers, what its manifest tells agents it exports, and what Claude's Help Center says the matching Claude
artifact exports. It is an evidence index, not a claim of parity. The Design System type's workflows are compared in
[design-system-evidence.md](design-system-evidence.md) and are not repeated here. Which agent tools and actions the
local daemon and a hosted server offer, including snapshots, is in [mcp-action-matrix.md](mcp-action-matrix.md).

[`packages/protocol/test/export-matrix.test.ts`](../../packages/protocol/test/export-matrix.test.ts) reads each
Export tab list from the editor's code and checks:

- every file an Export tab makes is in the type's `openArtifacts.exports`, and the other way round;
- the "Exports:" line agents read for each type (`typeLine`) names every one of those files;
- the summary tables in [docs/artifact-types.md](../artifact-types.md), its zh-CN copy and the three READMEs list every
  declared format;
- the two tables below match the code, every Claude claim names a source listed here with its page revision, and every
  `present` row names a format the Export tab really offers.

It does not check that a Claude claim is true, or that an export's file is right: that is each type's own tests and E2E.
Change this file and the test together.

## How to read it

**Export tab** lists the `format` ids the editor reports to the Shell, in its order, for a type that has content (for
Whiteboard, a board with a flowing arrow; Design, a page with artboards). A row can be disabled while the artifact is
empty, an export is running, the browser cannot encode video, or the viewer may not export. Two ids name their file
differently in the manifest: `video` is `mp4` and `markdown` is `md`. Data's `print` opens the print dialog and makes
no file, so no manifest names it.

**Declared to agents** is `openArtifacts.exports` in `artifact-types/<type>/artifact-type.json`. Agents read it as the
type's "Exports:" line and in `quickstart`, and are told to say so when a type does not export the format a person needs.
A format missing here is one an agent would wrongly refuse.

**Status**, in the Claude comparison, is one of:

- `present`: the Export tab offers a format for what the Claude source describes. It says nothing about the file being
  the same.
- `partial`: a narrower format or a part of it exists.
- `missing`: Open Artifacts offers nothing for it.
- `not verified`: the sources read do not say what Claude exports. It never means missing.

## Sources

| ID | Source | Page updated | Reviewed |
|---|---|---|---|
| E1 | [Help Center: What are artifacts and how do I use them?](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them) | 2026-12-22T23:05:11Z | 2026-12-23 |
| E2 | [Help Center: Get started with Claude Design](https://support.claude.com/en/articles/14604416-get-started-with-claude-design) | 2026-12-22T23:07:22Z | 2026-12-23 |
| E3 | [Help Center: Get started with Claude Docs](https://support.claude.com/en/articles/16923645-get-started-with-claude-docs) | 2026-12-22T23:05:59Z | 2026-12-23 |
| E4 | [Help Center: Get started with Claude Data](https://support.claude.com/en/articles/17454700-get-started-with-claude-data) | 2026-12-23T00:32:17Z | 2026-12-23 |
| E5 | [Help Center: Get started with Claude Motion](https://support.claude.com/en/articles/17454997-get-started-with-claude-motion) | 2026-12-17T19:58:15Z | 2026-12-23 |
| E6 | [Help Center: Get started with Claude Sheets](https://support.claude.com/en/articles/18324300-get-started-with-claude-sheets) | 2026-12-17T19:58:19Z | 2026-12-23 |
| E7 | [Help Center: Get started with Claude Whiteboards](https://support.claude.com/en/articles/18324319-get-started-with-claude-whiteboards) | 2026-12-17T20:03:40Z | 2026-12-23 |

"Page updated" is the `dateModified` each page publishes in its JSON-LD. E1's "View and export" section is the one place
that lists exports for several types; each type's own page is cited where it says more.

## Formats by type

| Type | Export tab | Declared to agents | Code | Notes |
|---|---|---|---|---|
| `slides` | `pdf`, `pptx`, `html`, `png` | `pdf`, `pptx`, `html`, `png` | [services/shell.ts](../../packages/slides-editor/src/services/shell.ts) | `png` is the current slide. |
| `design` | `png`, `jpeg`, `pdf`, `svg`, `html` | `png`, `jpeg`, `pdf`, `svg`, `html` | [lib/export-formats.ts](../../packages/design-editor/src/lib/export-formats.ts) | Each format has variants: `png` includes all artboards as a .zip; `svg` is the selected artboard or element, the drawing of **Copy as SVG**; `html` includes a .zip with images and code, one offline file, pages for Figma's capture extension and the entire project (.zip). |
| `design-system` | — | — | [artifact-type.json](../../artifact-types/design-system/artifact-type.json) | Other types install it; nothing is exported from its page. |
| `whiteboard` | `png`, `gif`, `mp4`, `json` | `png`, `gif`, `mp4`, `json` | [services/export-formats.ts](../../packages/whiteboard-editor/src/services/export-formats.ts) | `gif` and `mp4` only while the board has a flowing arrow. `json` is the board file: elements, outline, a preview and embedded pictures ([export/board-file.ts](../../packages/whiteboard-editor/src/export/board-file.ts)). Before matrix version 1 the manifest left `json` out. |
| `sheets` | `csv`, `xlsx` | `xlsx`, `csv` | [export/file-export.ts](../../packages/sheets-editor/src/export/file-export.ts), [export/xlsx-download.ts](../../packages/sheets-editor/src/export/xlsx-download.ts) | |
| `data` | `pdf`, `print`, `html`, `json` | `pdf`, `html`, `json` | [export/formats.ts](../../packages/data-editor/src/export/formats.ts) | `print` makes no file. `json` holds where each number comes from, the filters and a copy of the page. |
| `docs` | `docx`, `pdf`, `markdown`, `html` | `md`, `docx`, `pdf`, `html` | [app/shell.ts](../../packages/docs-editor/src/app/shell.ts) | |
| `motion` | `video`, `gif`, `mov`, `zip`, `html` | `mp4`, `gif`, `mov`, `html`, `zip` | [export/options.ts](../../packages/motion-editor/src/export/options.ts) | `mov` keeps a transparent background; a developer can turn it off with the `movExport` flag. The summary tables left MOV out before matrix version 1. |
| `page` | — | — | [artifact-type.json](../../artifact-types/page/artifact-type.json) | No editor; it publishes to a Node or Cloudflare site. |

The `.zip` archive of a whole artifact, which the summary tables also mention, is made with `open-artifacts archive` and is
not an Export tab row.

## Claude comparison

| Type | Claude export | Source | Open Artifacts | Status | Note |
|---|---|---|---|---|---|
| `slides` | PowerPoint | E1 | `pptx` | present | |
| `slides` | PDF | E1 | `pdf` | present | |
| `slides` | Google Slides, as editable files | E1 | none | missing | |
| `design` | .zip | E1, E2 | `html`, `png` | present | The entire project and an artboard's files as .zip (`html`), all artboards as images (`png`). |
| `design` | PDF | E1, E2 | `pdf` | present | |
| `design` | PNG | E1, E2 | `png` | present | |
| `design` | Standalone HTML | E1, E2 | `html` | present | |
| `design` | Send to another tool (E2 lists Canva, Gamma, Lovable, Miro, Vercel and others) | E1, E2 | none | missing | The HTML for Figma's capture extension is a file, not a send. |
| `design-system` | Not stated: E1 lists no export for design systems | not stated in E1 | none | not verified | See [design-system-evidence.md](design-system-evidence.md). |
| `whiteboard` | PNG | E7 | `png` | present | |
| `whiteboard` | Send to Lucid, Miro and Zoho Vani | E7 | none | missing | E7 also says a board can't be imported from a file; the board file (`json`), GIF and MP4 are Open Artifacts formats. |
| `sheets` | .xlsx | E6 | `xlsx` | present | |
| `sheets` | CSV | E6 | `csv` | present | E6 lists PDF export as not available yet. |
| `sheets` | Send to Google Sheets, Airtable, Smartsheet, monday.com or Asana | E6 | none | missing | |
| `data` | Not stated: E1 lists no export for Data, and E4 has no export section | not stated in E1 or E4 | none | not verified | |
| `docs` | Word (.docx) | E1, E3 | `docx` | present | |
| `docs` | PDF | E1, E3 | `pdf` | present | |
| `docs` | Markdown (.md) | E1, E3 | `markdown` | present | |
| `docs` | HTML | E1, E3 | `html` | present | |
| `docs` | Plain text | E1, E3 | none | missing | |
| `docs` | Google Docs | E1, E3 | none | missing | |
| `motion` | MP4 video | E1, E5 | `video` | present | E5: the whole animation or one scene. Not compared here. |
| `motion` | GIF | E1, E5 | `gif` | present | |
| `motion` | MOV, for an animation with a clear background | E5 | `mov` | present | |
| `page` | Not stated: E1 describes legacy artifacts' download, not a page type | not stated in E1 | none | not verified | |

## Version history

| Version | Date | Change |
|---|---|---|
| 2 | 2026-12-23 | Design gains `svg` (the selected artboard or element, #274). |
| 1 | 2026-12-23 | First version. Whiteboard's manifest gains `json` (the board file), and the summary tables gain Whiteboard's JSON and Motion's MOV. |
