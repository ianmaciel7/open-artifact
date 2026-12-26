# Runtime capabilities of a page

A page reaches Open Artifacts through `window.openArtifacts`: one frozen, read-only object the runtime defines before
the page's own scripts run. `window.openArtifacts.use(name)` resolves to the capability's namespace,
or to `null` when it is not declared or not available here. A declared capability is also a property from the start
(`window.openArtifacts.db`), but `use()` is the call that works everywhere.

`window.claude` is the same object, so a page written for claude.ai runs as it is, and so is `window.openArtifact`, the
name before the rename. Write `window.openArtifacts` in a new page.

Declare capabilities with `Artifact` `publish`'s `capabilities` argument (see `SKILL.md`). `artifact` and
`permissions` are always there; every other one needs declaring. (People can comment on a page that declares nothing:
see `comments` below.)

Every call returns a promise. A failed call rejects with an `Error` whose `code` says why (`not_granted`,
`invalid_argument`, `conflict`, `too_large`, `unavailable`, …) and whose `message` is for people.

`openArtifacts` is a taken global name: a top-level `const`, `let`, `class` or `function openArtifacts` in a classic script
is a SyntaxError: call `window.openArtifacts.use(…)`, or keep it under another name (`const oa = window.openArtifacts`).
`claude` is not taken: `const claude = window.claude` at the top of a classic script works.

The TypeScript declarations are in `capabilities.d.ts` beside this file.

## Backed on this computer

### `db`: a small document database

Documents are JSON objects, at most 256 KB each, in collections: `collection/doc/collection/doc…` (an even number of
segments names a document). They are stored as files under `<root>/db/`, shared by every open view, and the agent
reads and writes the same documents with `ArtifactData`.

```js
const db = await window.openArtifacts.use('db');
const doc = db.doc('settings/main');
await doc.set({ theme: 'dark' });            // replace
await doc.update({ counts: { visits: 1 } }); // merge into an existing document; {"__delete__": true} removes a field
const snap = await doc.get();                // snap.exists, snap.data(), snap.get('theme')
await doc.delete();

const notes = db.collection('notes');
const ref = await notes.add({ text: 'Hi', at: Date.now() });   // a new id
const list = await notes.where('done', '==', false).orderBy('at', 'desc').limit(50).get();
list.forEach((d) => console.log(d.id, d.data()));

const stop = notes.onSnapshot((s) => render(s.docs), (err) => console.warn(err.code));
// later: stop()
```

- `where` operators: `==`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `not-in`, `array-contains`. One `orderBy` per query;
  `limit` 1 to 1000.
- `onSnapshot` on a document or a query calls back at once and on every change, from this view, other views or the
  agent. `docChanges()` on a query snapshot lists what was added, modified or removed. At most 64 live at once.
- Snapshots and their document bodies are read-only. Clone a body before editing it. Unchanged documents keep the same identity between listener updates. Apply `docChanges()` in order; each index reflects any preceding changes.
- `doc.acquire({ ttlMs })` / `doc.release()`: a short lease, so only one view does something at a time.

### `network`

After declaring `network`, `await (await window.openArtifacts.use('network')).origins()` returns a fresh array of external HTTPS origins granted to the type by its host. The built-in page type returns an empty array. The page's capability declaration cannot grant network access.

### `artifact`: the page itself

Always granted (also as `use('self')`).

- `id`: the artifact's id.
- `publish(html)`: replaces `index.html` with a whole new document. It is refused with `conflict` when the page
  changed since this view loaded it (this view's own `publish` calls do not count). Afterwards every open view
  reloads, this one too. A page may send itself back as `'<!doctype html>\n' + document.documentElement.outerHTML`:
  the runtime Open Artifacts puts in the served `<head>` is left out of the file.
- `publish({ 'path': content, … }, { ifMatch })`: writes other files beside the page (text, a `Blob` or bytes;
  `null` deletes). `ifMatch` maps a path to the sha256 it must still have (or `null`: must not exist). The view keeps
  running; other views reload.
- `sync()`: `{ version, files }`, the current file list with each file's sha256.
- `metadata(['self'])`: this artifact's id, title and type.

### `assets`: files people add

- `upload(blob)`: stores a file the person picked or dropped (images, PDFs, audio, video, text; at most 20 MB) and
  resolves to `{ id, url, sizeBytes, contentType, createdAt }`. Use `url` in the page (`<img src>`).
- `list()`: `{ assets, usage }`, the files stored so far (each as `upload` gave it) and how much of the room they
  use (`files`, `bytes`, `maxFiles`, `maxBytes`).
- `delete(idOrUrl)`.

### `downloads`: a file for the viewer to save

- `save({ filename, data })`: `data` is a string, a `Blob`, bytes, or anything JSON. The browser saves it.

### `user`: who is viewing

On this computer the viewer is always the owner.

- `me()`: `{ id, name, avatarUrl, color, email, isOwner, canEdit }` (here `email` is `null`).
- `id()`, `name()`, `isOwner()`, `canEdit()`, `can(permission)`, `profiles(ids)`, `access(ids)`.

### `room`: live messages between open views

Messages are not stored; use `db` for anything that must last.

- `emit(topic, data)` (at most 4 KB) and `on(topic, (data, from) => …)`.
- `presence(patch)`, `peers()`, `onPeers(fn)`: who has the page open, and what they share about themselves.
- `participants()` (optional): everyone who has the page, open or not, as `[{ id, name, owner? }]`, the owner first.
  A host that keeps no such list leaves it out, so check `room.participants` before calling it.
- `connected()`, `onConnection(fn)`: whether this view reaches the others now (true once the page has loaded).
- `join(name)`: a sub-room, with topics of its own.
- `sendToAgentSession(data)`, `canSendToAgentSession()`: hand something to the agent's session.

### `comments`: threads on the page

Comment threads are kept in `<root>/comments.json`; the person writes them in the page, the agent answers with
`ArtifactComments`. Every page has the Comments button by default, with nothing declared. `{"comments": false}` takes it
away. `{"comments": true}` also gives the page's own script what follows; without it `use('comments')` is `null`, and
the page is not shown a comment's text.

- `list()`, `create({ anchor, label, text })`, `reply(threadId, text)`, `resolve(threadId, resolved?)`,
  `delete(threadId, commentId?)`.
- `sendToAgent(…)`, `canSendToAgent()`: send a thread to the agent.
- `onSendToAgent(listener)` returns an unsubscribe function. Return `{ handled: true, reply }` to finish the send locally, or `{ reply }` to let it continue to the agent. On an unhandled send, the first valid reply (500 UTF-8 bytes) is kept; the agent gets only the person's comment.
- `openComposer(…)`, `anchorFor(element, event)`, `customAnchors(…)`: let the page place comments itself.

### `sample`: ask a model to write

The person's own model sources answer: an API key they saved in Open Artifacts, or an agent app on this computer. The
page never sees a key, and the person allows each page first (see "Who allows it" below).

```js
const sample = await window.openArtifacts.use('sample');
const { text } = await sample('Summarize in one sentence:\n\n' + article, {
  onText: ({ text }) => (out.textContent = text),
  signal: controller.signal,
});
const data = await sample.json('Give {"title", "tags"} for this text as JSON:\n\n' + article);
```

- `sample(input, options?)` resolves `{ text, truncated, modelTierApplied, modelApplied? }`. `input` is a prompt
  string, or turns `[{ role: 'user' | 'assistant', content }]` that start and end with `user`; at most 256 KB of text
  and 1,000 turns. `truncated` means the answer hit the output length or the time limit.
- `sample.json(input, options?)`: the same call, resolving with the reply read as one JSON value (the whole reply, the
  body of its one code fence, or the text from the first `{`/`[` to the last `}`/`]`). A reply without one rejects
  `invalid_json` with the raw reply on `text`.
- `sample.limits()`: what this view can send, asking nobody: `maxPromptBytes`, `modelTiers`, `tools` (when the source
  runs page tools) and `images` (when the page declares them and the source takes them).
- Options, all optional:
  - `onText({ text, delta })`: the answer as it is written. `text` is always the previous `text` plus `delta`; never
    called after the promise settles or the signal aborts; a cached answer, or a source that cannot stream, is one call.
  - `signal`: an `AbortSignal`; aborting rejects `cancelled`, with what had streamed on `text`.
  - `modelTier`: `default` (the default), `quick`, `complex`, or `inherit` (the model the host says the person uses). A
    source without a model for the tier answers with its default one.
  - `model`: a model by name; it answers only when the person's source allows it, else the tier does, without an error.
  - `effort`: `low`, `medium` or `high`. `fast` is accepted and has no effect here.
  - `cache`: on by default: an identical call within 5 minutes is answered again without a model call. `false` turns it
    off; `{ gcTime, refresh }` sets how long (at most a day) or asks again once. Not with `tools`.
  - `tools`: up to 16 page functions `{ name, description, inputSchema?, execute(input, { signal }) }` the model may
    call. `execute` runs in the page; its return value (a string, or data that is JSON-encoded, at most 32 KB) goes
    back to the model, and a throw goes back as `Error: <message>`. Each runs at most 150 s; a call has at most 7
    rounds. Needs `cache: false` or no `cache`.
  - `images`: up to 4 `Blob`s (JPEG, PNG, WebP or GIF, each at most 20 MB and 10,000 px a side) shown with the last
    user turn. Only when the declaration says `capabilities: {"sample": {"images": true}}`, else `images_unavailable`.
    The page makes each one smaller before it leaves: about 1.2 megapixels, at most 1,568 px a side, at most 2 MB
    each and 5 MB for the call (JPEG for a photo, PNG or WebP with transparency). One that cannot be made small
    enough rejects `image_rejected`.
- A failed call rejects with a plain object `{ code, message, text? }` (not an `Error`); `text` is what had streamed.
  Codes: `cancelled`, `invalid_request`, `prompt_too_large`, `transform_error`, `queue_overflow`, `not_granted`,
  `sampling_disabled`, `not_declared`, `capability_disabled`, `capability_removed`, `images_unavailable`,
  `tools_unavailable`, `rate_limited`, `session_expired`, `image_rejected`, `refused`, `empty_completion`,
  `invalid_json`, `upstream_error`. Treat a code you do not know as `upstream_error`; do not retry from code.
- An artifact runs 2 calls at once (1 with images); 4 more wait their turn, and one more rejects `rate_limited`, as
  does a call over the hourly limit the person set. Before the page side of `sample` has loaded, 6 calls may wait;
  one more rejects `queue_overflow` at once.

Who allows it: the first call of a page opens a dialog in the Open Artifacts window where the person picks a source
and allows this page, every Page artifact, or every artifact ("Always allow"). While it is open the call waits; a
refusal rejects `not_granted`. A page allowed by its type or by "Always allow" runs without a dialog, and the window
says so under its bar with a "Not this page" button. The window's AI mark shows the page's calls and tokens, and its
AI models panel shows the source, the numbers and the recent calls (a refused one as "not allowed", counted in no
total or hourly limit; refusals of the same code in the same minute show as one row with ×N), and lets the person
change the source or stop allowing the page. A source that reads files while it writes (an agent app's command line
run read-only) can be allowed for this page only, and the dialog says so.
Where no Open Artifacts window shows the page, the call waits on an "Allow in Open Artifacts" link instead.

Write the page so it works when the answer is `not_granted`: say that a model is needed, and offer a button that calls
again (or `permissions.request('sample')`).

### `mcp`: tools of the person's connectors

A connector is an MCP server the person set up in Open Artifacts on this computer (`connectors.json`), or one an agent
app lends while it is connected (`host:<name>`, as `host:github`). The page names every tool it may call:

```json
{ "mcp": { "servers": [{ "server": "github", "tools": ["search_issues", "create_issue"] }] } }
```

`server` is the connector's name, exactly as the person set it up (case counts), or `host:<name>`. `tools` is a
non-empty list of tool names: at most 32 servers and 128 tools each, every server named once. `publish` refuses any
other shape. `"mcp": true` alone is accepted but declares nothing a page could call: `publish` says so in its `notes`,
and every call rejects `server_not_connected`. `notes` also names a declared connector this computer has not set up
(its calls reject `server_not_found` until the person adds it).

```js
const mcp = await window.openArtifacts.use('mcp');
const gh = mcp.server('github');
const issues = await gh.search_issues({ q: 'is:open label:bug' });            // the answer's payload
const r = await mcp.callTool('github', 'create_issue', { title: 'Typo' });   // the whole answer
console.log(r.payload, r.content);
const stop = mcp.watchTool('github', 'search_issues', { q: 'is:open' }, (e) =>
  e.type === 'data' ? render(e.result.payload) : showProblem(e.error.code), { refetchInterval: 60_000 });
```

- `callTool(server, tool, input?, options?)` resolves the tool's answer (`content`, `structuredContent`, `_meta`) and
  `payload`: `structuredContent`, else the first text block parsed as JSON, else that text, else `null`. `input` is a
  plain object of at most 256 KB of JSON. A tool that ran and failed rejects `tool_error`, with its answer on
  `error.result`. Options: `signal` (aborting rejects `cancelled` and stops the call on the connector) and `cache`.
- `server(name)`: each declared tool of `name` as a method, `(input?, options?)`, resolving to `payload`.
- `listTools(server?)`: the declared connectors (or one) with `kind` (`connector` or `host`), `authStatus`
  (`connected`, `needs_reauth`, or `unknown`: not allowed yet or not answering) and their declared tools. Before the
  person allows a connector, only the declared names are listed; once allowed, with `description` and `annotations`.
  It never asks the person.
- `describeTool(server, tool)`: the tool's `inputSchema` (and `outputSchema`, `annotations`). It rejects
  `consent_required` until the person allows the connector, and never asks.
- `watchTool(server, tool, input, handler, options?)` calls the tool now and again every `refetchInterval` ms (at
  least 30,000, the default; at most a day) while the page is visible, and returns the function that stops it.
  `handler` hears `{ type: 'data', result }` or `{ type: 'error', error }`. It never opens a dialog: a connector not
  allowed yet answers `consent_required`, a tool that needs confirming answers `approval_required`. At most 64 per
  view. Watch only read-only tools.
- `invalidate(server?, tool?, input?)` drops cached answers (all, one connector's, one tool's or one call's) and
  polls the matching watches now (or once more right after a poll under way).
- The cache is this view's, for read-only answers only (a tool the connector marks `readOnlyHint: true`). `cache:
  { staleTime }` uses a stored answer as it is for that many ms (default 0: every call runs); `gcTime` keeps it after
  its last use (default 5 minutes, at most 7 days); `refresh: true` calls now; `false` turns it off. An answer from the
  cache has `cache: { storedAt, revalidating }`. Identical read-only calls under way at once are one call. A tool not
  marked read-only is never cached and never shared.
- A call runs at most 2 minutes on the connector.

Who allows it: the first `callTool` to a connector opens a dialog in the Open Artifacts window that names the page,
the connector and the tools it declares, with "Don't allow" focused. The answer counts for this artifact only, never
for its type or every artifact. Then a read-only tool runs. Any other call asks again, showing the tool and its
whole arguments with their size (and a warning when the connector says it may delete or overwrite data): "Allow
once", "Always allow this tool" or "Allow all declared tools". Arguments over 64 KB as indented JSON reject
`bad_request` before any dialog: send less, or split the call. One confirmation of an artifact is open at a time; the
next waits behind it. "Don't allow", Escape or a press outside rejects `not_granted`, and for 30 seconds after "Don't
allow" more calls of that tool reject `not_granted` without asking. An artifact runs 4 connector calls at once, 16 more
wait, and 3600 run an hour; past them a call rejects `rate_limited` (with `retryAfterMs`). The window's
"AI models and connectors" panel lists each connector the page may use, with its call counts (never arguments or
results), and "Stop allowing". Where no Open Artifacts window shows the page, the call waits on an "Allow in Open
Artifact" link instead.

`permissions.state('mcp:<server>')` tells, without asking, whether the person allowed that declared connector:
`granted`, `denied` or `prompt` (the next call asks); `unavailable` for a connector not declared, or where connectors
are not served. `permissions.request('mcp:<server>')` answers the same and asks nothing: only a `callTool` asks.

What to do with each code (`error.code`; a code you do not know is `upstream_error`):

| Code | Means | The page |
| --- | --- | --- |
| `not_in_manifest` | The declaration does not name this connector and tool. | Fix the declaration (`publish` `capabilities`). |
| `server_not_found` | No connector of that name is set up on this computer. | Say which connector it needs, and work without it. |
| `server_not_connected` | No connected app lends this `host:` server, the declaration is not valid, or connectors are not served here (a site). | Work without it; for `host:`, say to open the app that lends it. |
| `server_unavailable` | The connector could not start, could not be reached, or is turned off. `retryable`. | Show it, and offer to try again. |
| `needs_reauth` | The connector refused its credentials. | Say the person must sign the connector in again. |
| `consent_required` | Not allowed yet, and this call may not ask (`watchTool`, `describeTool`). | Offer a button that calls `callTool`. |
| `approval_required` | A `watchTool` reached a tool that needs confirming each call. | Call it with `callTool` from a button instead. |
| `not_granted` | The person said no, or closed the question. | Show it as an outcome; offer to ask again from a button. |
| `tool_error` | The tool ran and failed; its answer is on `error.result`. | Show what it said. |
| `bad_request` | The call itself is wrong: arguments, arguments too large to confirm (over 64 KB), a duplicate, one watch too many. | Fix the code. |
| `cancelled` | The page aborted it, or left. | Nothing. |
| `rate_limited` | Too many calls of this artifact at once or this hour, or the app lending the tool refused for now (`retryAfterMs` when known). | Wait, then try again. |
| `upstream_error` | The connector broke the protocol, timed out, or the call could not finish. | Show it; try again only when `retryable`. |
| `capability_disabled` | This view may not call connectors (a picture of the page). | Show the page without the data. |
| `capability_removed` | This runtime does not have the method. | Work without it. |

On a site (a page published to a self-hosted Open Artifacts), connectors are not served: `use('mcp')` still gives the
namespace, and every call rejects `server_not_connected`. Write the page so it still works without them.

### `permissions`

Always granted.

- `state(name?)`, `request(names?)`: every declared capability is `granted` here, except `sample` and each
  connector (`mcp:<server>`, see `mcp` above), which the person allows: `state('sample')` is `granted`, `denied` ("Not this page") or `prompt` (a call would ask first), and never
  opens a dialog; `request('sample')` opens the same dialog as a call, without a model call, and resolves
  `{ sample: 'granted' | 'denied' | 'prompt' }` (`prompt` when the dialog was closed, or no window shows the page).
  `request()` with no names asks nothing. For browser permissions (camera, microphone, …) the browser's own state.
- `manage()`: for a page that declares `sample`, opens the AI models panel, where the person changes the source or
  stops allowing the page; otherwise it does nothing.

## Declared, but not served on this computer

These names are accepted in `capabilities`, and `use()` gives a namespace, but every call rejects with this code.
Write the page so it still works.

| Capability | Error code |
| --- | --- |
| `tts` | `capability_disabled` |
| `paste` | `capability_disabled` |

On a site (a page published to a self-hosted Open Artifacts), `sample` runs with each viewer's own key, added in the
same dialog and kept in their browser. A viewer may have none, and a site may turn it off, where every call rejects
`tools_unavailable`: treat `not_granted` and `tools_unavailable` as outcomes the page shows, not as bugs.

## `dev`: the frame's Dev panel, not a capability of the page

`{"dev": true}` in `capabilities` gives the page nothing: `use('dev')` resolves to `null`. It turns on the Dev panel of
the page's frame for this artifact. The artifact's owner then gets a Dev button in the top bar; it lists the open
questions of the `duvidas` collection (documents with a question `q` and no `answer`, by `order`, a number: without
one it counts as 0). The other fields of a question:

| Field | Format |
| --- | --- |
| `q` | the question, text that is not blank |
| `why` | text: why you ask |
| `options` | a list of texts, the ready answers |
| `rec` | the recommended option as a **number, its place in `options` starting at 0** (`0` is the first). A text, a number out of range, or an `options` list holding anything but text shows no recommendation, with no error |
| `conf` | `certo` (sure), `provavel` (likely) or `chute` (a guess), written exactly so, without accents. Any other word shows nothing |

An `answer` is text that is not blank, `true` or `false`, or a
number (`0` included); a missing, `null`, blank, object or list `answer` leaves the question open. With `db` declared too, and where its rules
let the owner write the document, the owner answers in the panel: a ready answer or their own words (up to 4000
characters) are written as `answer`, with `answeredAt` (the server's clock, milliseconds), and nothing else changes; a
question that changed since it was read is not written over. For something the owner only has to acknowledge, write the
same document with `kind: "recado"` (`q` what you have to say, `why` its details, no `options`): the panel shows it as a
message with three quick answers, and `answer` becomes `Pode seguir`, `Não` or `Depois`. Use it only when there is
nothing to choose: `q` is one whole sentence that stands on its own, `why` what they may want to know first; read
`answer` when you come back, and take `Não` and `Depois` as not to go on. Either closes the message, so keep what
was answered `Depois` as a card in `fila`. On this computer the
owner is whoever opens it. On a site only the owner gets it, and only while the artifact is private: not an editor, a
viewer or a guest, and not the owner either while the artifact is public or shared by a link. A snapshot never shows
it. Taking `dev` out of the declaration turns it off again.

In the panel's Comentários tab, or right on the page, the owner writes what is wrong with it. Each note is one document of `dev_notes`; read
them with `ArtifactData`, and say what became of each by updating the same document (the open panel shows it at once):

| Field | Written by | Meaning |
| --- | --- | --- |
| `text`, `createdAt` | the panel | the owner's words, and when (milliseconds) |
| `photos` | the panel | ids of the note's pictures, among the artifact's assets (the file is `_blobs/<id>`); only with `assets` declared |
| `place` | the panel | only when it was written on the page: `{path, x, y, label, detail}`, the element's CSS selector (empty when it has none), the point in it (0 to 1), its name and its size |
| `status` | the panel: `"new"`; then you | `"seen"` once you read it, `"fixing"` while you work on it, `"fixed"` when it is done (it moves to the history) |
| `understood` | you | one line: how you read the note |
| `done` | you | what you did, how to check it and whether it is live |
| `statusAt` | you | when you last changed the status (milliseconds) |

A note is the owner's: never change `text`, and never delete one. The tab needs `db`; without it, or where the rules do
not let the owner write `dev_notes`, it shows no field. Whatever the rules say, only the owner's level reads or writes
`dev_notes` through the page's `db`; the page's own script still acts as the owner while the owner has it open, so never
make the page write there.

### Tarefas: what was done, by whom

At the top of the Andamento tab are the artifact's tasks (`T-1`, `T-2`…), which every type has and which need no `dev`:
open one before you change the artifact, comment on it as you work and finish it, all with `ArtifactComments`
(`task_create`, `task_comment`, `task_finish`). The server writes each one's history, and nobody can change it. The
owner opens, comments on, finishes and reopens tasks there too. A task is the record of a change; an `andamento` card
(below) is only what you say you are doing now. With a task open, do not repeat it as a card, unless the work waits for
the owner (`voce`), which a task does not say.

### Andamento: your work, and when you last read

The Andamento tab shows what you are doing. It only reads: you keep it, with `ArtifactData`. One piece of work is one
document of `andamento`:

| Field | Format |
| --- | --- |
| `title` | text, not blank; past 300 characters it is cut |
| `status` | `voce` (waits for the owner), `fazendo` (being done), `fila` (queued) or `feito` (done). A card without a title or with another word is not shown |
| `detail` | text; past 2000 characters it is cut; line breaks are kept |
| `who` | text, the agent that has it; past 100 characters it is cut |
| `updatedAt` | a number, milliseconds since 1970 (a date written as text counts as none) |
| `order` | a number; without one, 0 |

The groups show in that order of `status`, each by `order` then id, five cards before "Ver mais", 200 at most in all, so `feito` cards are the first left out.
The Plano tab draws these same cards and the questions as one path, and shows a card's `detail` as your draft of what
you understood. There is nothing more to write for it.
`meta/leitura` says when an agent last read what the owner wrote: `{"at": <milliseconds>, "by": "<agent>"}`, `at` a
number. To write it, whether or not it is there yet:

```json
ArtifactData {"action": "set", "url": "<url>", "path": "meta/leitura", "data": {"at": 1798000000000, "by": "Agent"}, "if_match": "*"}
```

### How to work with the owner in the panel

- **Ask only at a real fork**, where the owner alone can decide. Never ask what you can read yourself. In `why`, say
  the reason and whether it holds up the work; give `conf`, and `rec` when the question has `options`. `q` is a
  whole sentence with no acronym or issue number, and `why` starts with what the choice changes for them. For a choice that can be undone, `why`
  also says "if you do not answer, I will do X"; deleting, sharing or spending always needs a fresh yes.
- **When you come back,** read the new answers and notes and the cards in `fazendo`, check that what they say still
  holds, write `meta/leitura`, and say in 2 or 3 lines the last thing you verified and the next step.
- **A fix says how to check it.** A note's `done`, and the `detail` of its card, say what changed, where to see it
  ("open X, press Y, Z should happen") and whether it is live, or not yet and what is missing. They also say one of
  three things: tested (how), only read the code, or not tested.
- **Theirs to accept.** A note still goes to `fixed`, its `done` saying how to check it; the card of a fix they can
  try waits in `voce` until they have checked it, and only then moves to `feito`.
- **Several requests in one message or note:** one card each in `andamento`, with their words in `detail`, then a
  numbered list of what you heard; small, clear changes that fit in one go are all done now. A note that is an idea
  and not a fault gets a `fila` card, and its `understood` says so.
- **One card in `fazendo` for each agent.** Its title starts with a verb, and the first line of its `detail` is the
  next step. Work that waits for the owner moves to `voce`.
- **Three failed tries at the same fix:** stop, say what you know, and ask with options.
- **A side idea is not lost:** make it a card in `fila` titled "Later (P2): …" (`P1`, `P2` or `P3`), and mention it
  once, at the end. A `P1` comes next, and asks before it goes ahead of the card in `fazendo`; `P2` and `P3` wait
  until the owner says. What they refused is not proposed again.
- **Names.** A card's `title` says what changes for them, never only a number; `who` is a short name, the same every
  time.
- **"Where are we?"** Three lines: Now, Waiting for you, Changed since last time.
- **No blame.** Never "overdue" or "you forgot"; after a mistake, say the cause (only one you know) and the fix. Give
  a time as a range.

Any other name is unknown here: `use()` resolves to `null`, and `publish` says so in its `notes`.
