# Design System

[中文](design-system.zh-CN.md) · [All artifact types](../artifact-types.md)

**Design System** turns your brand guidelines, frontend codebase, design files, or raw assets into a structured, browsable, and editable local **brand book**—and acts as the single source of truth that **Design**, **Slides**, **Data**, and **Motion** artifacts can install and reuse.

> **When NOT to use Design System:** Don't use it for one-off UI mockups or free-form HTML style guides (use [Design](design.md)).

## Key features

- **Multi-theme design tokens with WCAG contrast checks**: Manage `color` (multiple themes like Light/Dark with automatic contrast inspection), `type` (font files, families, text style groups), `spacing`, `radius`, `shadow`, and custom token families (`opacity`, `zIndex`, `motion`, …) in `project/tokens.json`.
- **Living brand book**: Author `project/README.md` plus up to 24 extra Markdown guideline sections, topped by a live visual cover (`components/Cover/preview.html`).
- **Live component previews & API props**: Showcase real components via `components/<Comp>/preview.html` alongside usage guidelines (`README.md`) and TypeScript prop tables (`<Comp>.d.ts`), loaded from a local component bundle (`components/bundle.js` + `bundle.css`). When a component throws with the props tried live, the preview names the error; the next props render it again, and an error about props already changed is not shown. Ordinary props changes keep the component's own state. A component the bundle doesn't export shows why instead of rendering: `window.<namespace>` not set, the component not on it (with the names that are), or an export that is not a React component, such as a string that would otherwise draw a plain HTML element.
- **Organized brand asset library**: Group logos, icons, illustrations, videos, and PDFs under `project/assets/<Group>/` with configurable tile sizes (`xl` to `xs`).
- **Auto-generated outputs**: Every save (or `open-artifacts generate`) automatically regenerates `tokens.css`, `manifest.json`, `api/` cards, and the README usage block from `tokens.json`—keeping one source of truth. While `tokens.json` does not parse, `tokens.css`, `api/tokens.md` and the README keep describing the last tokens that did (and `generate` says why, exiting 1).
- **Built from real sources**: Extract exact tokens, fonts, and exported components directly from an existing code repository, design tool export, or brand folder—or start lean from scratch.
- **Cross-artifact reuse**: Other artifacts (`design`, `slides`, `data`, `motion`) install a Design System so their color/type menus, fonts, and components stay synced with your brand.

## How to use (for users)

### Create a design system
```text
/open-artifacts design-system extract our brand tokens, fonts and React components from ./src
/open-artifacts design-system create a brand book for Acme from these logo files and guidelines
```

Without an agent: the **Design system** tile on the home page starts one blank and opens it. On its welcome page, **Start by
hand** goes to its sections, where you add colors, type, spacing and assets yourself.

### Browse, edit & apply across artifacts
- **Keyboard navigation**: Press Enter on a section in the navigation list to focus that section. While focus is in the navigation or content, press Control+F6 (Command+F6 on Mac) to move between the current section and its navigation entry.
- **Search**: Type in the navigation's search field (Ctrl+K, Command+K on Mac) to find tokens, text styles, components, brand-book sections, assets and files. A component is found by its name, the group it is listed under (**Components** and **Pages** included), its summary, its card's subtitle, and the props and variants its type declaration names; a result found through a prop says which (`Components · variant: ghost`). Results named exactly as you typed come first, then names that contain it, then items that only mention it. Up to 80 results are listed, with a count of how many matched when there are more. Press Enter for the first result, or the arrow keys to choose one; picking a result with the keyboard opens its section and moves focus into it.
- **Component groups**: The Components view groups components by `<!-- @dsCard group="…" -->` (unmarked ones fall under **Components**, or **Pages** for pages). With more than one group, each heading collapses and expands it (Enter/Space, or ←/→). The chevron next to **Components** in the navigation lists the groups with their counts and components, with **Expand all** and **Collapse all** (a single group has neither and never collapses); picking one scrolls to it, and search opens a collapsed group to show its result. The choice is remembered in this browser for each artifact.
- **Edit tokens live**: Adjust hex/oklch colors, check contrast ratios across Light/Dark themes, tweak type scale/spacing, or drop brand media into asset groups. A color or shadow value the page would not keep (not a color, an alias of a missing token or of the token itself, or one that closes a circle of aliases; for a shadow, text the page's plain-value check refuses, such as one with `var()`) is not saved, even when `tokens.json` already holds it: the page says why and `tokens.json` stays as it was. A shadow is checked as text only, so one the browser cannot draw can still be saved. The same goes for spacing, radius and other scale values: one the page would drop, with the token, is not saved and the page says what the family accepts (a spacing or radius must be a length such as `16px` or `1.5rem`, or `0`; a radius can also be `full`; another scale value must be a number or plain text; no scale value may use `var()` or `url()`). A refused or empty value does not stay in its field: the field shows the stored value again.
- **Finish setting up asks first**: On a system with editing turned off (`editing: "off"`), the owner's **Finish setting up** first says that it asks the agent to reorganize the files, that Undo can't take that back, and that the system's own navigation or interactive pages may not come back as they were; to keep a copy, duplicate the design system first. Cancel sends nothing. One confirmation sends the request once: while it is on its way the button reads Sending… and the dialog doesn't open again; if it fails, the button comes back and only a new confirmation sends it again. The page checks again at the moment of the confirmation that the viewer is still the owner, with an agent, editing still off and edit access kept, and otherwise sends nothing.
- **Undo your own edits**: Edits save by themselves. Undo (Command+Z on Mac, Control+Z elsewhere) and Redo (Shift+Command+Z or Control+Y) revert only your own steps: a change your agent or another viewer made since stays. When it touched the same token, key or lines as the step, nothing changes and the page says so. Quick edits to one field count as one step; an edit made after Undo is always a step of its own.
- **When a save fails**: The page keeps your edits and tries the save again, waiting longer each time. In the Open Artifacts app its top bar then shows that it is reconnecting, and **Save now** in the title menu saves at once (after a save already on its way, if one is). Choosing it again while that save waits or runs adds no save of its own. It is also there when the failed save carried only files the page generates itself, such as `tokens.css`.
- **Reuse in other artifacts**: When creating a deck, UI design, dashboard, or film, tell your agent *"use our Acme design system"*.
- **Keep in sync**: If a system is synced from code (`"editing": "code"`), edit the source code and ask your agent to re-sync (or press **Resync from code**). The agent shows which repository it read last time, asks which one to read now, and asks you separately before it runs the repository's install or build.
- **Newer systems stay as they are**: A design system whose index has a later version than this Open Artifacts reads (`v` above 3) opens read-only, `open-artifacts check` reports it as an error, and `open-artifacts generate` changes nothing. Update Open Artifacts to edit it.
- **Edit access taken away while the page is open**: When the host refuses a save because you can no longer edit the design system, the page turns read-only, says that the changes since the last save were not saved, and stays read-only until you open it again. A later change to the index that allows editing (an agent turning `editing` off and on again) does not give edit access back, and neither does leaving an earlier version that was open, or being opened, when the save was refused.
- **One upload per asset path**: When several upload records in `design-system.json` name the same asset path (two entries for one group, or a group record and a `blobs` record) with different upload ids, `open-artifacts check` reports it as an error instead of picking one silently. Until you keep one record, the page, `manifest.json` and the served file all use the first record the Assets view lists. Records naming the same upload are fine, and a file at that path under `project/` always wins.
- **Download the original**: When Open Artifacts saves the download for you (the owner, on your computer), an asset kept as a file under `project/assets/` is saved only as the bytes the page lists for it (their SHA-256). If the file changed since the page listed it, nothing is saved and a message says so; try again once it has synced.
- **See what a removal breaks**: Before you remove an asset, the Remove dialog names the files that still refer to it (the brand book, component previews and other files the page has read; the index and generated files are left out), so you know which references will break. A reference counts when it gives the asset's path (`assets/Logos/mark.svg`, also at the end of a sentence), a path relative to the file's own folder (`mark.svg` in `assets/Logos/README.md`), as written or URL-encoded the way the page writes URLs (`A%26B.svg` for `A&B.svg`). An upload's `/_blob/<id>` address is not listed: removing the asset only drops its record, so that address keeps working (deleting the upload itself is a separate step, refused while anything still names it). A path that resolves to another file is not counted (`assets/Other/assets/Logos/mark.svg`, `mark.svgé`), and a full URL counts only in the page's own `…/project/<path>` form. A path assembled in code, or one that leaves out part of the folder, is not found.
- **Comment & revise**: Pin comments on tokens, components, or docs and click **Send to agent**.
- **Pick fonts**: In the Typography section, the font picker lists the design system's fonts, fonts installed on this computer and the Google Fonts catalog. If the catalog cannot be loaded, the picker shows an error and a **Retry** button; the design system's and installed fonts stay available, and the current font is not changed. Reopening the picker can retry previews that failed to load while offline. A Google family the tokens name whose stylesheet failed to load (for example while offline) is not kept as loaded: the next change to the tokens looks it up and links it again, in the page and the component previews. Nothing retries on its own.
- **Upload font files**: Fonts you upload in Typography or drop on the welcome page are read before they are added. A file that is not a font a browser can load (damaged, cut off, an HTML error page saved as `.woff2`, a ZIP) is not added, and a message says why. A font whose licence flags (OpenType `OS/2` `fsType`) forbid embedding is not added either, since the design system serves its fonts to every page and export that uses it. These flags are read in TrueType, OpenType and WOFF files (compressed or not), but not in WOFF2 files. A file with the same contents as a font already in `fonts/` is not added again under its new name, and a font whose extension does not match what it holds is stored under the right one.

### Bring a design system over from claude.ai

A design system made on claude.ai is written in this type's own format (`project/design-system.json`, `tokens.json`, `README.md`, `components/`, `assets/`), so Open Artifacts can make a local copy of it. On claude.ai, share the design system with anyone who has the link and copy the link from its Share menu (`https://claude.ai/artifact/<id>`). Paste it to your agent ("import this: https://claude.ai/artifact/…"), or run:

```bash
open-artifacts import https://claude.ai/artifact/<id>                      # into your Open Artifacts folder
open-artifacts import https://claude.ai/artifact/<id> --folder ./brand     # into a folder of your choice
```

Without an agent, paste the link into **Import from link…** in the home page's **+** menu (`open-artifacts open`; in
Open Artifacts Desktop the tab bar's **+** menu, or **File > Import from Link…**) and choose **Make a copy**: the copy goes into your Open Artifacts folder and
opens. When it leaves an upload out, the dialog says which before the copy opens, and **Open** opens it. Another kind
of claude.ai artifact is refused in the dialog, which says how to bring a Claude doc, sheet, whiteboard or dashboard over instead.

- The copy is a new design-system artifact of this computer, named from its title (`claude-design-system` without one); an agent opens it for you. Changing it changes nothing on claude.ai. Other artifacts here install it like any design system.
- The design system must be shared publicly, with anyone who has the link; otherwise the copy is refused (`not_found`). Ask its owner to share it that way.
- What comes over: every file of its project (`design-system.json`, `tokens.json`, the README and guideline sections, `components/`, `assets/`, …) and the uploads those files name, such as the logos and fonts `design-system.json` keeps as uploads, which become the copy's own uploads. An upload claude.ai no longer has is left out, and the answer names it.
- What does not: comments, the artifact's stored data (claude.ai shows that only to people who are signed in), and claude.ai's own editor files.
- Design systems, [design canvases](design.md#bring-a-design-over-from-claudeai), [slide decks](slides.md#bring-a-deck-over-from-claudeai) and [pages](page.md#bring-a-page-over-from-claudeai) copy this way. A Claude doc, sheet, whiteboard or dashboard is refused (`unsupported`): its content stays on claude.ai, and what its link shares is only Claude's editor. The answer says how to bring it over instead ([Docs](docs.md), [Sheets](sheets.md), [Whiteboard](whiteboard.md), [Data](data.md)). Another kind is refused too, and the answer says what it is.
- `https://claude.ai/code/artifact/<id>` and the design system's content address (`https://<uuid>.frame.claudeusercontent.com/…`) work too; anything after `#` or `?` is ignored.
- Nothing of yours is sent: no sign-in, no cookie. Any failure writes nothing. When claude.ai asks for a check that only a browser passes, the copy cannot be made just then (`download_failed`): try again later.

## How to use (for agents)

- **Type ID**: `design-system` (`type_url: "open-artifacts://type/design-system"`)
- **Storage model**: Project files under `<root>/project/`:
  - `project/design-system.json` — index (`v: 3`, `layout: "files"`, `createdOnFiles`, `title`, `namespace`, `libraries`, `groups`, `assetGroups`, `lastChange`). **Always write this file LAST.**
  - `project/tokens.json` — structured list-based tokens (`{"tokens": [{"name","value","usage"}]}` per family; `type` uses `fonts`, `families`, `groups`). *Note: Convert W3C DTCG map-shaped JSON to list shape before writing.*
  - `project/README.md` (+ optional `*.md` sections) — brand book; never edit inside the `<!-- open-artifacts:usage -->` block. Only a complete block (opening and closing marker, each on its own line, outside code fences and indented code blocks) is replaced on save; text after an opening marker that never closes is kept as written, and `check` warns about it. While a code fence in the README never closes, the save leaves the README as written (the block would land inside the fence) and `check` warns until the fence is closed. The block is written with the README's own line ending (a CRLF README stays CRLF). A published system's markerless tail (a `---` rule, then `## Consuming this system (generated — do not edit)`) is removed only up to the first `#` or `##` heading not marked generated, so notes after it are kept.
  - `project/components/<Comp>/` — `preview.html`, `README.md`, `<Comp>.d.ts`, plus `components/bundle.js`, `bundle.css`, `index.d.ts`, `lib/*.js`, and `components/Cover/preview.html`.
  - `project/assets/<Group>/<file>` & `project/fonts/<file>` — prefer real files over uploads so they copy cleanly when installed into other artifacts.
  - **Generated (never hand-write)**: `tokens.css`, `manifest.json`, `api/*` cards. A stale component or asset-group card is removed only when the previous `manifest.json` records it in `cards` (the cards the last generate wrote, each with the SHA-256 of its text) and it is unchanged since; any other file under `api/` (notes brought with an imported system, even at a card's name such as `api/components/Notes.md` or `api/assets/Logos-2.md`, a card a person edited, a card from before `cards`) is kept. Nothing is generated over an index without its marker (a legacy system before its clean-up).
- **From claude.ai**: a link to a design system shared publicly on claude.ai becomes a design-system artifact with `Artifact {action: "import", source: "https://claude.ai/artifact/<id>"}`; the result's `notes` name any upload left out ([Bring a design system over from claude.ai](#bring-a-design-system-over-from-claudeai)).

### Workflow & commands

| Task | Under daemon (MCP tools) | Standalone CLI (`artifact-types/design-system/scripts/cli.mjs`) |
| --- | --- | --- |
| Create | `Artifact {action: "publish", type_url: "open-artifacts://type/design-system", title, open: "after_first_write"}` | `open-artifacts open <root> --type design-system --title "<name>" --json` |
| Generate derived files | `Artifact {action: "call", url, name: "generate"}` | `open-artifacts generate <root>` |
| Upload media to group | `Artifact {action: "call", url, name: "upload", args: {file, group}}` | `open-artifacts upload <root> <file> --group <Group>` |
| Validate | `Artifact {action: "call", url, name: "check"}` | `open-artifacts check <root>` |

### Key rules for agents
1. Write `project/design-system.json` **once, last** after reading it fresh—so you never clobber edits or media a user added in the page. Update `lastChange`.
2. Never write generated files (`tokens.css`, `manifest.json`, `api/*`); let the open page or `generate` produce them.
3. In `tokens.json`, avoid CSS functions (`var()`, `calc()`, `color-mix()`) and named colors (`red`, `transparent`), which are dropped by the parser; run `check` to catch any dropped tokens.
4. When building from code or a design tool, read `artifact-types/design-system/reference/from-code.md` or `from-design-tool.md` first.
5. A `react` or `react-dom` listed in `libraries` with no `file` loads from a pinned CDN build only at an exact version from 16 to 18 (`18.3.1`). A range, a tag or another major loads nothing, and `check` reports it as an error; carry any other React as files under `components/lib/`.

For complete schema, cover, and bundling rules, read [artifact-types/design-system/SKILL.md](../../artifact-types/design-system/SKILL.md) and `artifact-types/design-system/reference/`.
