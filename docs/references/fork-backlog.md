# Open Artifacts backlog

A tracker for the fork while repository Issues are disabled. An open or partial item is not a production claim. “Implemented in source” still needs runtime verification. Existing initiatives: [offline sync #15](https://github.com/ianmaciel7/open-artifact/pull/15), [static validation #16](https://github.com/ianmaciel7/open-artifact/pull/16), [local visual audit #17](https://github.com/ianmaciel7/open-artifact/pull/17). Those links track review work, not release evidence.

| ID | Work | Status | Next acceptance step |
|---|---|---|---|
| 1 | Rendered visual audit | Partial · [#17](https://github.com/ianmaciel7/open-artifact/pull/17) | Integrate with the editor and validate on hosted preview. |
| 2 | Design System compliance | Open | Report token and variant drift, then add a reviewed correction with undo. |
| 3 | Design System dependency updates | Partial | Extend existing ds-sync with version diffs, conflict review and rollback. |
| 4 | Web reference capture | Open | Start with authorized image + URL attribution; separate reference from editable canvas. |
| 5 | Artifact conversions | Partial | Inventory existing routes and test one native Whiteboard-to-Docs flow. |
| 6 | Agent change review and undo | Partial | Audit existing Docs/Sheets coverage; test a guarded reviewable Sheets batch. |
| 7 | Data query certification | Open | Bind a user review to the source, query and parameter revision. |
| 8 | Formula diagnostics | Needs verification | Characterize invalid references, cross-tab formulas and locales before adding diagnostics. |
| 9 | Agent-edited cells | Needs verification | Check history identity and run grouping before adding opt-in highlights. |
| 10 | Google Sheets import and refresh | Partial | Validate authorized range import and report unsupported formulas before live refresh. |
| 11 | Docs review comments | Partial | Verify anchored comments and suggestions before adding an opt-in review workflow. |
| 12 | Connected charts in Docs | Open | Validate a chart snapshot with provenance first; then evaluate authorized refresh. |
| 13 | Whiteboard collaborator follow | Implemented in source | Verify with two sessions, including stop and manual navigation; do not rebuild. |
| 14 | Voice brainstorming | Open | Prototype editable notes from an explicit pasted transcript before adding microphone access. |
| 15 | Miro and Lucid interchange | Needs verification | Test a small editable import and document fidelity; ZIP and image export are separate. |
| 16 | Explore and templates | Open | Pilot curated template metadata and private copies with attribution. |
| 17 | Remix and provenance | Partial | Build on existing remix and copy routes; test provenance for a private copy. |
| 18 | External editor integrations | Needs verification | Document direction, authentication and fidelity; validate existing Figma and Claude paths first. |
| 19 | Draggable preview toolbar | Open | See acceptance criteria below. |

## 19. Draggable preview toolbar

## Problem
The floating preview toolbar can cover the content being inspected. Let users move the toolbar without moving the artboard, panning the viewport, or interacting with the prototype beneath it.

## Acceptance criteria
- Move it with a dedicated handle (mouse and touch); toolbar buttons remain independently clickable.
- Provide keyboard move or dock-position controls and a reset to default. Escape cancels an in-progress move.
- Clamp it to the visible preview bounds and keep it reachable after resize, zoom, or fullscreen changes.
- Keep position as a local preference, not a change to the canvas or shared artifact. Preserve the default for users who do not move it.
- Verify pointer, touch emulation, keyboard, narrow viewport, and repositioning without accidental canvas pan or button activation.

Scope: preview chrome only, not dragging artboards or sidebar entries.
