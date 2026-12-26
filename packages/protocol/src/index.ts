/**
 * `@openartifactsai/protocol`: the typed contracts of Open Artifacts.
 *
 * - `refs.ts`: artifact / type URLs and Session Refs.
 * - `manifest.ts`: `artifact-type.json`.
 * - `library.ts`: the daemon's records and the Library API (`/api/open-artifacts.*`).
 * - `folders.ts`: library folders: their records, the rules for names and moves, and the `folders.*` routes' bodies.
 * - `folder-handoff.ts`: a folder's handoff checkpoint as the summary given to the next collaborator (CLI and page alike).
 * - `folder-shares.ts`: sharing a library folder to a site: the share's record, which shares take what, what a share sends.
 * - `harness.ts`: the Harness API (`/__harness`, JSON-RPC) and polling API.
 * - `type-server.ts`: `entry.start`, `/__open-artifacts/*` and the Type API.
 * - `wake.ts`: wake messages from pages to agent sessions.
 * - `link.ts`: the Link API between a daemon and a cloud host (`/api/open-artifacts.link.*`).
 * - `share.ts`: the share service (sharing an artifact to the web, read-only, by link) and the daemon's routes for it.
 * - `sites.ts`: the sites an artifact can be shared to, what each offers (the discovery document), and an artifact's shares.
 * - `claude-link.ts`: the links an artifact is copied from: a share's copy link, or an artifact's on claude.ai.
 * - `archive-paths.ts`: which paths of an artifact folder an export zip and a Link sync carry.
 * - `shell.ts`: the Shell's chrome and host `postMessage` protocols.
 * - `tools.ts`: the agent tools' schemas.
 * - `prompt.ts`: the agent's system prompt.
 * - `skill.ts`: the `/open-artifacts` skill as a template (`SKILL.md` is its default rendering).
 * - `settings.ts`: `settings.json`.
 * - `mcp.ts`: MCP versions, messages and one message's answer, shared by the daemon's and the host's `/mcp`.
 * - `mcp-modern.ts`: MCP revision 2026-07-28: per-request versions and capabilities, its headers and errors.
 * - `mcp-events.ts`: the MCP Events extension: event types, occurrences, poll and stream.
 * - `mcp-feedback.ts`: the `artifact.feedback` event both servers send: its data and its schema.
 * - `network.ts`: which host names plain `http` is allowed for (this computer, a private network).
 * - `title-from.ts`: reading a type's `titleFrom` (where an artifact's title lives in its files).
 * - `page-capabilities.ts`: the runtime capabilities of a frame page, and a `page` artifact's declaration of them.
 * - `sample.ts`: the `sample` capability: the page API, its wire messages, `models.json`, `grants.json`, usage records.
 * - `page-mcp.ts`: the `mcp` capability of a page: its declaration, page API, wire messages and Harness bodies.
 * - `declaration.ts`: a frame type's inline `// artifact.json` declaration, read statically (never run).
 * - `type-authoring.ts`: what `open-artifacts types check` asks of a type folder, and of one to share.
 * - `type-package.ts`: type packages (`types pack`, `types install`): the share rules, the installed index, the notice.
 * - `stream.ts`: reading a streamed body: server-sent events and newline-delimited lines.
 * - `pending.ts`: a table of calls waiting for their answer, each ended once (answer, deadline, abort, disconnect).
 * - `errors.ts`: errors on the wire.
 * - `legacy-wire.ts`: the names the wire protocols had before the rename, still accepted from older peers and files.
 *
 * Everything here is platform neutral: no Node or DOM APIs.
 */
export * from './refs.ts';
export * from './errors.ts';
export * from './comment-threads.ts';
export * from './chat-recipients.ts';
export * from './chat-delivery.ts';
export * from './manifest.ts';
export * from './library.ts';
export * from './folders.ts';
export * from './folder-shares.ts';
export * from './folder-handoff.ts';
export * from './folder-instructions.ts';
export * from './folder-notes.ts';
export * from './site-tasks.ts';
export * from './projects.ts';
export * from './credentials.ts';
export * from './harness.ts';
export * from './type-server.ts';
export * from './wake.ts';
export * from './waiting.ts';
export * from './link.ts';
export * from './share.ts';
export * from './sites.ts';
export * from './claude-link.ts';
export * from './media-types.ts';
export * from './archive-paths.ts';
export * from './shell.ts';
export * from './tools.ts';
export * from './prompt.ts';
export * from './skill.ts';
export * from './settings.ts';
export * from './mcp.ts';
export * from './mcp-modern.ts';
export * from './mcp-events.ts';
export * from './mcp-feedback.ts';
export * from './network.ts';
export * from './title-from.ts';
export * from './page-capabilities.ts';
export * from './dev-notes.ts';
export * from './sample.ts';
export * from './page-mcp.ts';
export * from './declaration.ts';
export * from './type-authoring.ts';
export * from './type-package.ts';
export * from './stream.ts';
export * from './pending.ts';
export * from './legacy-wire.ts';
export * from './hosted-copy.ts';
export * from './page-dependencies.ts';
