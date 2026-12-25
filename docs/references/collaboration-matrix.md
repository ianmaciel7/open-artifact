# Comments and version history by artifact type

**Matrix version:** 1
**Sources reviewed:** 2026-12-23
**Revision audited:** `43cf1099e901d99c3b5116cb1ae8e90a9499377f` (main, after #146)

This is the comments and version history part of the per-type parity audit
[#135](https://github.com/ianmaciel7/open-artifact/issues/135): for each built-in type, whether it keeps comment
threads, whether its editor shows and restores earlier versions, and what Claude's Help Center says about the matching
Claude artifact. It is an evidence index, not a claim of parity. Export formats are in
[export-matrix.md](export-matrix.md), and agent tools and actions in [mcp-action-matrix.md](mcp-action-matrix.md).

[`packages/protocol/test/collaboration-matrix.test.ts`](../../packages/protocol/test/collaboration-matrix.test.ts) checks
that each folder of `artifact-types/` has one row in each table, that the comments column equals the type manifest,
that every cited code file exists and contains its marker, and that every Claude claim names a source listed here with
its page date. It does not run the editors, and it does not check that a Claude claim is true. Change this file and the
test together.

## How to read it

**Comments** is `openArtifacts.comments` in `artifact-types/<type>/artifact-type.json`.

**History view** and **Restore** are about the editor's page on the local server. What a hosted site serves, and who may
restore, were not audited. Each cites a file and a piece of text in it that shows the wiring.

- `present`: the editor's page offers it.
- `partial`: only a narrower form exists, or only outside the editor's page. The note says which.
- `missing`: nothing in the audited code offers it.
- `not verified`: not checked, or the sources read do not say. It never means missing.

## By type

| Type | Comments | History view | View code | Restore | Restore code | Note |
|---|---|---|---|---|---|---|
| `slides` | true | present | [HistoryDialog.tsx](../../packages/slides-editor/src/components/HistoryDialog.tsx) `<HistoryPanel history={history}` | present | [history.ts](../../packages/slides-editor/src/services/history.ts) `history.restore(version, paths)` | |
| `design` | true | present | [HistoryPreview.tsx](../../packages/design-editor/src/components/HistoryPreview.tsx) `<SharedAside history={designHistory}` | present | [history.ts](../../packages/design-editor/src/services/history.ts) `designHistory.restore` | |
| `design-system` | true | present | [Collab.tsx](../../packages/design-system-editor/src/components/Collab.tsx) `<HistoryPanel` | present | [history.ts](../../packages/design-system-editor/src/services/history.ts) `history.restore(n, paths)` | |
| `whiteboard` | true | present | [VersionHistory.tsx](../../packages/whiteboard-editor/src/ui/VersionHistory.tsx) `<HistoryPanel` | present | [version-history.ts](../../packages/whiteboard-editor/src/services/version-history.ts) `history.restore(n)` | |
| `sheets` | true | present | [sheet-page.tsx](../../packages/sheets-editor/src/app/sheet-page.tsx) `shell.offerHistory(` | present | [version-history-pane.tsx](../../packages/sheets-editor/src/history/version-history-pane.tsx) `versionHistoryMessages.restore()` | Keeps its own versions, from the workbook's edit log. |
| `data` | true | present | [SidePanel.tsx](../../packages/data-editor/src/app/SidePanel.tsx) `<HistoryPanel />` | present | [store.ts](../../packages/data-editor/src/history/store.ts) `history.restore(n)` | |
| `docs` | true | present | [shell.ts](../../packages/docs-editor/src/app/shell.ts) `history: true` | present | [data.ts](../../packages/docs-editor/src/history/data.ts) `doc.restore(` | Keeps its own versions, per tab. |
| `motion` | true | partial | [history-cli.ts](../../packages/type-server/src/history-cli.ts) `history.versions()` | partial | [install.ts](../../packages/motion-editor/src/agent-undo/install.ts) `pushUndo(`, [history-cli.ts](../../packages/type-server/src/history-cli.ts) `restoreOnDisk` | The server records versions, and the type server's command line (`open-artifacts-type-server history`) lists and restores them. The page only takes back changes (the agent's turn, undo). The page's "versions" strip holds variants of the film, not history. |
| `page` | not declared | partial | [cli-history.ts](../../packages/daemon/src/cli-history.ts) `history.versions()` | partial | [page-history.ts](../../packages/daemon/src/page-history.ts) `export function restorePage(` | No editor. A page can declare the `comments` capability itself ([page guide](../types/page.md)). On this computer each `Artifact publish` keeps a version of the page's files, and `open-artifacts history <root>` lists, shows and restores them; `db/` and comments are never rewound. The page has no history view, and what it writes itself in the browser is not recorded. |

[docs/artifact-types.md](../artifact-types.md) says in its introduction that each type has version history, and that
`page` keeps its versions only on this computer, outside the page (the command line, above). `motion` has no history
view in the editor's page.

## Claude comparison

| Type | Claude comments | Claude history view | Claude restore | Note |
|---|---|---|---|---|
| `slides` | present (E1, E9) | not verified (not stated in E1 or E9) | not verified (not stated in E1 or E9) | E1's "Undo" reverses an edit Claude made; it is not a list of versions. |
| `design` | present (E2, E9) | missing (E2) | not verified (not stated in E2) | E2 says Claude Design has no version history yet, and suggests asking Claude to save the current work first. |
| `design-system` | not verified (not stated in E8) | not verified (not stated in E8) | not verified (not stated in E8) | |
| `whiteboard` | present (E7) | not verified (not stated in E7) | not verified (not stated in E7) | |
| `sheets` | present (E6) | present (E6) | present (E6) | |
| `data` | not verified (not stated in E4) | present (E4) | present (E4) | |
| `docs` | present (E3) | present (E3) | not verified (not stated in E3) | |
| `motion` | not verified (not stated in E5) | not verified (not stated in E5) | not verified (not stated in E5) | |
| `page` | not verified (not stated in E1 or E10) | not verified (not stated in E1) | not verified (not stated in E1) | E10 describes a Commenter access level for artifacts in general and names no type matching `page`. |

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
| E8 | [Help Center: Set up your design system in Claude Design](https://support.claude.com/en/articles/14604397-set-up-your-design-system-in-claude-design) | 2026-12-15T00:24:24Z | 2026-12-23 |
| E9 | [Help Center: Use artifacts with a keyboard or screen reader](https://support.claude.com/en/articles/17457950-use-artifacts-with-a-keyboard-or-screen-reader) | 2026-12-15T00:17:08Z | 2026-12-23 |
| E10 | [Help Center: Share artifacts](https://support.claude.com/en/articles/9547008-share-artifacts) | 2026-12-22T23:21:40Z | 2026-12-23 |

"Page updated" is the `dateModified` each page publishes in its JSON-LD.

## Version history

| Version | Date | Change |
|---|---|---|
| 1 | 2026-12-23 | First version. |
