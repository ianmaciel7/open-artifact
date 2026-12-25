/**
 * The prepared requests the page offers (welcome cards, the cover, the read-only bar), kept apart from the agent
 * session so they can be read and tested on their own.
 *
 * A request about code names its source anew each time and never stands in for the owner's go-ahead to run a
 * repository's install or build (`artifact-types/design-system/reference/from-code.md`).
 */

/** Prepared requests offered by the page (welcome cards, the cover). */
export const REQUESTS = {
  fromConnectors:
    'Build this design system in its existing folder. Check this session’s connectors for a design file, code repository, drive or wiki with my brand materials. Tell me which sources are available and ask which to use. If none are connected, ask me about the brand, colors, typography and accessibility needs in one message and draft a starter system from my answers.',
  fromCode:
    'Build this design system from a GitHub repository using the design-system skill’s reference/from-code.md. Update this system in place. Ask me once which repository, branch and package to use. List what you found (variables by theme, text styles, fonts, logos, components) and wait for my go-ahead before writing. Running the repository’s install or build needs my separate go-ahead, asked for on its own once you know what it would run; this request is not that go-ahead.',
  fromUploads:
    'I uploaded brand files to this design system (fonts in fonts/, files in assets/). Build the tokens, README and cover from them.',
  cover: 'Change the cover of this design system: ',
  finishSetup:
    'Finish setting up this design system: it has `editing: "off"` in design-system.json. Run the checks, fix what they report (tokens, components, previews, README), then remove `editing` so the page can edit it again. Tell me what you changed.',
  resyncFromCode:
    'Resync this design system from its code (it has `editing: "code"`) using the design-system skill’s reference/from-code.md. Tell me which repository, ref and package tokens.json `meta` recorded last time (provenance only, not a source to read), then ask me once which repository, branch and package to read now. Update tokens, text styles, fonts and components to match, and keep the README and notes. Running the repository’s install or build needs my separate go-ahead, asked for again for this code: an earlier go-ahead does not carry over, and this request is not that go-ahead. List what changed since the last sync.',
} as const;

/**
 * What the page says before it sends {@link REQUESTS.finishSetup}, as Claude's help article says it of the same
 * button ("Move from standalone Claude Design to Claude"): the reorganization can't be undone, the system's own
 * navigation or interactive pages may not come back as they were, and a duplicate made first keeps a copy.
 */
export const FINISH_SETUP_NOTICE = {
  title: 'Finish setting up?',
  description:
    'This asks the agent to reorganize the files of this design system so you can preview and edit its sections. Undo can’t take it back, and your own navigation or interactive pages may not come back as they were. To keep a copy, duplicate the design system first.',
  confirmLabel: 'Finish setting up',
} as const;
