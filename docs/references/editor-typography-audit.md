# Editor typography inventory

Source audit: 2026-12-14; fork baseline `4f6321b7c811b34b919c54eed572f60e6eebb181`. Follow-up to #31, #32, #33 and #34. This is a static inventory, not computed-style or export-fidelity certification.

## Official Claude evidence

- [Artifacts and templates](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them): identifies Docs, Slides, Design, Data, Sheets, Whiteboards and Motion; describes exports and design-system application to designs and decks.
- [Design](https://support.claude.com/en/articles/14604416-get-started-with-claude-design): confirms design-system typography and direct editing, including font popups.
- [Design systems](https://support.claude.com/en/articles/14604397-set-up-your-design-system-in-claude-design): confirms typography capture from provided sources, including fonts, and application to designs/decks.
- [Whiteboards](https://support.claude.com/en/articles/18324319-get-started-with-claude-whiteboards): confirms native shared boards, shapes and sections. Does not establish an exact font catalog.
- [Sheets](https://support.claude.com/en/articles/18324300-get-started-with-claude-sheets): confirms formatting, spreadsheet editing and XLSX interchange; it does not enumerate fonts.

These sources establish capabilities, **not** exact CSS stacks, available weights, licensing permissions or embedding guarantees. No authenticated Claude editor DOM or screenshot was inspected. Do not infer font names from images or copy proprietary assets.

## Open Artifacts source matrix

All file paths below refer to the pinned baseline. Chrome and document content are distinct layers.

| Editor | Chrome / content evidence | Picker / persistence | Export evidence and gap | Claude comparison |
|---|---|---|---|---|
| Shared UI | `packages/ui/src/theme.css`: Inter Variable (bundled), then installed Inter, then system sans; JetBrains Mono/system mono; `styles.css` body 13px | `fonts.ts` catalog, categories, weights, italics, variable axes and detection; `font-picker.tsx` reusable chooser | Shared parser, embedding and subsetting in export-kit are not proof every format uses them | Exact chrome not verifiable |
| Design | `packages/design-editor/src/styles.css` overrides mono with SF Mono and control weight 435; artboard HTML/CSS independent | `lib/fonts.ts` duplicates availability measurement; `PropertiesPanel.tsx` consumes it | `lib/export-fonts.ts` fetches Google CSS/WOFF sources with notices; validate failure and licensing | Font popup/design-system support confirmed; exact families unknown |
| Whiteboard | `packages/whiteboard-editor/src/lib/fonts.ts` and `styles.css`: Inter/system stack, display same, separate code/emoji; canvas measurement must match CSS | Shared font loading remeasure exists; fixed family stack, not a persisted per-object family picker | PNG uses measured board stack; verify any new schema against collaboration and export | Native board confirmed; family picker unknown |
| Docs | `packages/docs-editor/src/styles.css` and `editor/text.css`: Inter Variable/system, serif and mono content stacks | `page/font-lists.ts`: six device fonts plus semantic sans/serif/mono; constrained DocFont schema | Preserve format-specific fallback; DOCX/PDF/HTML fidelity requires fixtures | Living Docs and exports confirmed; exact families unknown |
| Slides | `packages/slides-editor/src/lib/fonts.ts`: 7 web-safe and 17 Google choices plus generic options; face records for hosted fonts | Separate catalog with weights and italics; DeckFace persists stylesheet references | `services/export/font-embedding.ts`, `font-tables.ts`, `fonts.ts`; validate PPTX/PNG/PDF/HTML individually | Design system and deck exports confirmed; exact catalog unknown |
| Sheets | `packages/sheets-editor/src/styles/theme.css`: own Inter/JetBrains stacks with CJK/Consolas fallbacks and density scales | `packages/sheets-core/src/agent/edits.ts`: font format allows bold, italic, underline, strikethrough, size and color, not family | Family support requires schema and import/export work, not just a menu | Formatting/XLSX confirmed; exact family parity unknown |
| Motion | `packages/motion-editor/src/styles.css` Inter stack; scenes have separate typography | `packages/motion-core/src/fonts/` catalog, variants, built-ins, fetched records; separate FontMenu | `packages/motion-editor/src/export/fonts.ts` checks notices and eligibility for source exports; validate video separately | Motion template/MP4 confirmed; exact catalog unknown |
| Data | `packages/data-editor/src/styles.css` Inter stack; generated dashboard styling may vary | No shared content picker established by this audit | `packages/data-editor/src/export/` static HTML, print/PDF; font embedding not established | Data template confirmed; catalog unknown |
| Design System | `packages/design-system-editor/src/views/Typography.tsx` uses shared FontPicker; `services/fonts.ts` links Google faces into samples/previews | Tokens store family/style definitions; uploaded and hosted sources distinguished | Reuse token/source metadata; verify license and cross-editor consumption | Typography capture and design/deck reuse confirmed |
| Page | Free HTML/CSS rather than a native content font picker | Author stylesheet remains source of truth | Do not inject editor font into page content; check packaged assets separately | Interactive tools/pages described; no equivalent picker confirmed |
| Product Development | No artifact-type directory at this revision (`git ls-tree --name-only <sha>:artifact-types`) | Not applicable in this source snapshot; verify separately if enabled in a deployment | Not applicable in this snapshot | No equivalent template established by the official sources above |

## Priorities and intentional exceptions

1. Normalize chrome tokens, starting with Data and Motion body defaults, without changing authored content. Keep Docs document stacks, Whiteboard measured content, Sheets density/CJK and formula styles, and Design's existing mono override until visual evidence justifies a change.
2. Share detection/search metadata and provide adapter-specific capabilities; migrate existing records conservatively. Whiteboard and Sheets require schema changes; do not show unsupported choices.
3. Reuse export-kit and Motion's existing licence inventory. Device presence is not permission to redistribute; unknown licences must not result in font bundling.
4. Separate per-format testing: original and fallback face, upright/italic/weight, accents (ação, português, João), CJK/emoji, failed network, cold reload, permissions, offline and zoom. Compare geometry, clipped text, baselines, wrapping, warnings and actual output. A passing source test does not establish visual parity.

## Shared control weight

The shared Tailwind token `--font-weight-control` generates `font-control` at weight 435 for Data, Design, Design System, Docs, Motion, Slides, Whiteboard, and the frame comment UI. These editors previously declared the same weight locally. Sheets retains its existing 500 override and the shadow-root collaboration comments retain 450. Authored artifact typography is unchanged.

## Reproduce the source inventory

```sh
git checkout 4f6321b7c811b34b919c54eed572f60e6eebb181
git ls-tree --name-only HEAD:artifact-types
git grep -n -E 'font-family:|--font-(sans|mono|serif):|--doc-(sans|mono|serif):|--wb-face:' -- packages
git ls-tree -r --name-only HEAD packages | grep -E 'font|typography|theme\.css'
```

For the visual acceptance gate, create synthetic fixtures (no private artifacts), capture every editor's normal/hover/focus menu and inspector in light/dark at 100% and 200% zoom, record computed family/size/weight/line-height/tracking and document content separately. Repeat in the current authenticated Claude interface when available. Mark an inaccessible editor or undisclosed catalogue as not verifiable; do not substitute invented values. Export each supported fixture and compare against an approved baseline. Store screenshots only after checking they contain no private data.

## Browser evidence protocol

Use only synthetic fixtures and record artifact type, editor surface (chrome or authored content), browser/OS, language, theme, zoom, state, tested commit and font-load outcome. Compare the same fixture at the baseline and candidate revisions. Test the platform's zoom command for 200% rather than CSS `zoom`; record viewport and device-pixel ratio separately.

| Case | Controls and fixtures | Pass criteria |
|---|---|---|
| Default and fallback | Toolbar, menu, inspector and comment; await `document.fonts.ready` then repeat with web fonts unavailable in the QA run | Intended shared or local stack, no accidental face change outside the scope; Portuguese accents, mixed CJK and emoji remain readable |
| Density and zoom | Standard and compact controls; 100% and 200%, light and dark; include narrow available width and long labels | No newly clipped or obscured text, overlap, loss of actions, or unintended wrap; compare measured geometry consistently |
| Keyboard | Tab into controls, open menu, move selection, Escape and restore focus | Visible focus, readable labels and unchanged access to all actions |
| Authored content | Explicitly chosen face, mixed emphasis, spreadsheet and rich-text examples | Stored family/weight references remain identical; sample export separately rather than infer it from chrome |

For each selected element, record `fontFamily`, `fontSize`, `fontWeight`, `lineHeight` and `letterSpacing` from `getComputedStyle(element)` alongside its dimensions. A CSS family list is not necessarily the face that rendered a glyph; record the browser's rendered-font report when available, including fallback glyphs. Keep the candidate and baseline captures paired and label missing evidence explicitly.

Scope note: shared `--font-sans` keeps its baseline fallback order after the bundled `Inter Variable` (see below); `--font-sans-roboto` preserves the pre-existing Roboto choice for Data and Motion only. Docs and Whiteboard retain their own existing stacks. Sheets keeps its language fallback and density tokens, and its cells keep their own stack (see below); don't interpret these overrides as drift.

### Verified on 2026-12-16

Chromium 158.0.8127.0, offline, baseline `4f6321b` vs this candidate: **40** matching before/after synthetic rendered comparisons (eight editor CSS entry points plus frame and collaboration comment styles, light/dark, 390/1440 CSS pixels). The fixtures used the actual compiled stylesheets and reported CSS family list, size, weight, line-height, tracking, and element width/height on the fixture container, control and monospace sample. The text included Portuguese accents, CJK and emoji. The measured control weights were 435 in the seven shared editors and frame comments, 500 in Sheets, and 450 with the collaboration comment stylesheet. These fixtures do not mount production editor components, test actual glyph fonts, simulate browser zoom, verify exports, or establish Claude parity.

### Actual Data editor smoke, 2026-12-16

Built the Data bundle and served a synthetic dashboard through the native local artifact route in Chromium 158.0.8127.0. `e2e/data.test.mjs` checks the real Sources toolbar control: Inter-to-Roboto fallback, weight 435, matching size in light and dark, an actual background color change, positive bounds at 720 CSS pixels and a 2× visual viewport scale, and opening the Sources list by keyboard Enter. The existing PDF case also passed: a real download with a PDF signature and three pages, preserved off-screen scroll content, and unchanged live layout. This verifies one editor and one rendered/raster PDF path, not embedded font identity, browser-menu zoom, or the other editors' interactions.

### Declared versus bundled Inter, 2026-12-23

The only Inter face the editor pages declare is editor-kit's `@import "@fontsource-variable/inter/wght.css"`, whose `@font-face` rules name the family `Inter Variable`. The shared chrome stacks `--font-sans` and `--font-sans-roboto` started with `"Inter"`, which matches only a copy installed on the computer, so on a machine without Inter the chrome of Data, Design, Design System, Docs (its controls that use `font-sans`), Motion, Slides and Whiteboard rendered in `ui-sans-serif`/`system-ui` although the bundled file was on the page. Docs content (`--doc-sans`) and the collaboration comments (`--cds-font-sans`) already named `Inter Variable` first.

Both shared stacks now start with `"Inter Variable", "Inter"` and keep the rest of their baseline fallback order. `scripts/editor-typography.test.mjs` compiles each of the seven editor stylesheets with Tailwind and checks that the first family of each shared stack is one an `@font-face` rule on that page declares, and that an installed `Inter` stays the second choice.

Not changed, and still open: the Shell and host folder page (they did not load the bundled face; the Shell does now, see below), and `--font-mono`: no editor page declares a `JetBrains Mono` face, so monospace chrome renders the installed copy or the system monospace. Not verified: no browser run of this change (no rendered-font report), no comparison with Claude's own editors.

### Sheets and Whiteboard chrome, 2026-12-23

Sheets and Whiteboard set one family for the whole page, chrome and content alike, and neither named the bundled face. Sheets' own `--font-sans` started with `"Inter"`, and it also reached the cells: the body's family was the one cells were drawn in and the one `createTextWidthMeasurer` measured with. Whiteboard's body used the board's `--wb-face`, so toolbars, menus, the find bar and version history used the board stack.

Chrome and content are now separate tokens, and only the chrome's changed:

| Editor | Chrome (changed) | Content (unchanged) |
|---|---|---|
| Sheets | `--font-sans` (and so `--ui-font-sans`, the body and `.ui-root`): `"Inter Variable"`, then the previous stack, CJK fallbacks included | `--ui-font-cells`, the previous stack, on `.sheet-grid` (cells, the cell editor, entry hints, copies of cells), `.sheet-records`, the measuring box and the chart frame's body; `--ui-font-sans-display` follows it; `grid/cell-faces.ts` has the measurer read it, not the body's family |
| Whiteboard | the body: shared `--font-sans` | `--wb-face`, equal to `BOARD_SANS_FONT_STACK`, on `.wb-surface` and the rules that already named it |

Design's section titles are drawn as Whiteboard's are, so they take the board stack too: `BOARD_SANS_FONT_STACK` (and the display and mono stacks) now live in `whiteboard-core`, `whiteboard-editor/src/lib/fonts.ts` re-exports them, and Design sets `--section-face` from it (`design-editor/src/lib/section-theme.ts`) for the title and its rename field. The title had a copy of the stack and the rename field a shorter one (`Inter, ui-sans-serif, system-ui, sans-serif`); the two lists agree up to `system-ui`, which every current browser supports, so nothing should render differently (read from the stacks, not checked in a browser). `packages/design-editor/test/section-theme.test.ts` checks that the section stylesheet names no family of its own.

On a computer with Inter installed, nothing renders differently. Without it, only the chrome changes from the system sans to the bundled Inter. Kept as they were: the Sheets 500 control weight, `--font-mono`, labels drawn inside the board surface or the grid (selection and collaboration labels, row and column headings), and the import dialog's heading measure, which is chrome and measures the chrome's family as before. `scripts/editor-typography.test.mjs` checks that every editor page's body family starts with a face that page declares, and that the Sheets cell and Whiteboard board stacks are unchanged. Not verified: no browser run of this change, so there is no rendered-font report and no before/after screenshots.

### The Shell's bundled Inter, 2026-12-23

The Shell's stylesheet (`packages/shell/src/styles.css`, used by the Shell page and the home page) imports the shared theme, so its body asked for `Inter Variable` first, but nothing on the page declared that face: on a computer without Inter its bar, panels, menus and dialogs rendered in the system sans while the editor below them used the bundled Inter. The stylesheet now imports `@fontsource-variable/inter/wght.css`, the same file editor-kit gives the editors, and `@openartifactsai/shell` depends on that package at the version editor-kit uses. The stack is unchanged.

On a computer with Inter installed the Shell renders as before (an installed `Inter` was already the next family). Without it, the Shell chrome changes from the system sans to the bundled Inter, which matches the editors' chrome; this is a visible change on those computers. `scripts/editor-typography.test.mjs` now checks every page in the table, the Shell included, not only the editors. Not verified: no browser run, so no rendered-font report and no before/after screenshots.

### Compiled chrome typography, by page

Each page's stylesheet as Tailwind compiles it: the first family its body asks for, the first `--font-mono` family, whether an `@font-face` rule on that page declares (ships) that family, the weight `font-control` resolves to, and the body's size, line height and tracking. The body's values are its own rule's, or the ones it inherits from `html`, with custom properties taken from `:root` (where the body reads them) and a root em counted as 16px; a unitless line height is shown with the length it gives at that size. Density, theme and component scopes further down the page are not the body's and are not in the table. A family the page does not declare renders only where it is installed; elsewhere the browser uses the next family in the stack. This is what each page asks for, not a rendered-font report, and it says nothing about Claude's editors. `node scripts/editor-typography.mjs --write` regenerates the table; `scripts/editor-typography.test.mjs` fails when it differs from the stylesheets.

<!-- chrome-typography:start (generated by node scripts/editor-typography.mjs --write) -->
| Surface | Stylesheet | Body family (first) | Bundled on the page | `--font-mono` (first) | Bundled on the page | `font-control` weight | Body size | Body line height | Body tracking |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Data | `packages/data-editor/src/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
| Design | `packages/design-editor/src/styles.css` | Inter Variable | yes | SF Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
| Design System | `packages/design-system-editor/src/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
| Docs | `packages/docs-editor/src/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
| Motion | `packages/motion-editor/src/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
| Sheets | `packages/sheets-editor/src/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 500 | 13px | 20px | normal |
| Slides | `packages/slides-editor/src/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
| Whiteboard | `packages/whiteboard-editor/src/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
| Frame comments | `packages/server-sdk/src/frame/client/comments-ui/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
| Shell | `packages/shell/src/styles.css` | Inter Variable | yes | JetBrains Mono | **no** | 435 | 13px | 1.5 (19.5px) | normal |
<!-- chrome-typography:end -->

Read from the table (open, not changed here): no page declares a `JetBrains Mono` face, and Design's `--font-mono` asks for `SF Mono`, so monospace chrome is an installed copy or the system monospace everywhere. The Shell (the bar and panels around an artifact, and the home page built from the same stylesheet) now loads the bundled face too (see "The Shell's bundled Inter" above). Docs' body is its content stack `--doc-sans`; Sheets' 500 weight is its intentional exception (see above). Every page's body is 13px with no tracking; the line height differs: 1.5 (19.5px) from Tailwind's `html` default on nine pages, and 20px on Sheets, whose body takes `--ui-leading-body` (1.25rem). This is the body only: controls, menus and inspectors set their own sizes, and no browser measured them here.

**Status:** source inventory, chrome family substitutions in all eight editors and shared control-weight token; no complete visual audit, picker rollout, export validation, or issue closure.
