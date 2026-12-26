# Page

[中文](page.zh-CN.md) · [All artifact types](../artifact-types.md)

**Page** is a free HTML page: one complete document the agent writes itself, kept as `index.html` in the artifact's folder with any files it loads beside it. It opens as a live local page you use and comment on. Use it for small interactive things no other type fits: a widget or tool, a calculator, a mini game, an explainer page, a poll, checklist or sign-up sheet that remembers what people do on it.

> **When NOT to use Page:** Don't use it for a slide deck ([Slides](slides.md)), a UI design or landing page to iterate on ([Design](design.md)), a dashboard from data ([Data](data.md)), a document ([Docs](docs.md)), a spreadsheet ([Sheets](sheets.md)) or an animated film ([Motion](motion.md)).

## Key features

- **Your own page, whole**: no template, framework or build step. The page's `<title>` is the artifact's title.
- **Runtime capabilities you declare**: the page asks `window.openArtifacts.use("db")` (`window.claude` is the same object, for pages written for claude.ai) for a small shared database, uploads, a file to save, who is viewing, live messages between open views, comments, one of your model sources (`sample`) and tools of your connectors (`mcp`). Only what the agent declares is granted, and you allow models and connectors yourself.
- **Live**: every open view reloads when `index.html` or the declaration changes; database writes show in every view at once.
- **Versions of the page's files, on this computer**: each `Artifact publish` to a page keeps a version of its files in `<root>/history/` (first what changed on disk since the last version, such as the agent's own edits, then what the publish wrote; one publish, one version). `open-artifacts history <root>` lists them newest first, `open-artifacts history <root> show <n> <path>` prints a file as version `n` left it, and `open-artifacts history <root> restore <n> [path…]` brings it back as a new version, so a restore can be undone too. Only the page's own files are kept: what people wrote through the page under `db/`, its comments and the folder's bookkeeping are never rewound. If a restore cannot finish, it says so and leaves the files as they were; if it finished but its hidden staging folder could not be removed afterwards, it says so as a warning and names that folder. A file of the page that cannot be read (no permission, a disk error) is never recorded as deleted: that version is skipped, the publish still goes through, and a restore is refused until the files can be read. The versions stay on this computer: the page's zip (its download, and what a publish sends) leaves `history/` out. There is no history view on the page yet, what the page itself writes in the browser is not recorded, and a hosted site keeps no versions of a page.
- **Comments**: on by default, as in every other type: whoever may comment has the Comments button, and threads are kept beside the page and answered by the agent. Declaring `comments: false` takes the button away; declaring `comments: true` also gives the page's own script the threads (`use("comments")`). In comment mode (the Comments button or Alt+C; Esc leaves it) on a page that places no anchors itself, the element under the pointer is outlined with what it is called and its size (`button "Save" · 120×32`); a click comments on it, and the agent gets that name with the element's selector, size, the point clicked within it and the viewport. Outside comment mode the page's own clicks are untouched.
- **Inspect mode**: Alt+I, pressed while the page has focus, turns it on and off for any page (Esc leaves it). The element under the pointer is outlined in blue with its name, its size and its distances to its parent's edges (`button "Save" · 120×32 · ↑16 ←24 →24 ↓8 to parent`), drawn as red guides with the parent's outline dashed. While inspecting, G shows or hides a layout grid over the viewport: 12 columns with 24 px gutters and margins from 1024 px wide, 8 columns (16 px) from 600 px, 4 below, and an 8 px baseline; a note in the corner says which. Alt+I is reserved on every page, whether or not anyone inspects it: outside a text field the page never receives it, so give a shortcut of your own another key (Alt+C is reserved the same way for whoever may comment, unless the page declares `comments: false`, and for the owner on pages with the Dev panel). While inspecting, the page also gives up G and Esc, except in a text field; an Esc the page handles itself (`preventDefault()`) does not end inspecting. Its clicks stay its own, nothing is stored, and a page reloaded while inspecting comes back to it.
- **Dev panel (open questions, the owner's answers and notes)**: off unless the artifact turns it on by declaring `dev` (`capabilities: {"dev": true}` on `Artifact` publish; it is no capability of the page, which gets nothing from it). The artifact's owner then sees a **Dev** button in the top bar, beside **Share** and **Chat** (where no such bar is drawn, the button sits in the corner of the page's frame). It opens a panel docked beside the page, which gets narrower and is never covered (on the right, 420 px to begin with). Its edge is dragged, or moved with the arrow keys, Home and End, from 320 to 1200 px and never past 60% of the window (a double click goes back to 420). There are no buttons to set how it looks: its text and its lists follow its width by themselves (13 px up to the usual width, 15 px at the most). The width, tab and whether it is open are kept for each artifact in that browser, so the page loads again as it was left. On a window narrower than 760 px it takes the whole width, over the page, until **Ver o app** or Esc closes it, and there it does not come back by itself when the page loads again. **Abrir em outra janela**, in the panel's head, moves the whole panel into a browser window of its own, to keep on a second screen: every tab works there, with the same live data, and the page has its full width back. The **Dev** button then shows another icon and brings that window to the front, and **Comentar na página** still works: press it there, then click the place in the page's window. Closing the window, or **Voltar para o lado da página** in it, puts the panel back beside the page. The window belongs to the page that opened it: it closes when the page is left or loaded again, and the panel is then beside the page. Its address is `about:blank`. Where no window can be opened (a browser that blocks pop-ups, and Open Artifacts Desktop, which opens none), the panel says so and stays where it is. The Dev panel and the Chat pane are open one at a time: opening one closes the other, and a message being written in Chat is still there when it opens again (one already sent is not). The panel lists the open questions of the page's database (documents of its `duvidas` collection with a question `q` and no `answer`; an answer is text that is not blank, `true`/`false` or a number, `0` included), in the order of their `order`. Each is a card: the question, how sure the agent is (`conf`: `certo`, `provavel` or `chute`), its reason (`why`) folded behind **Ver explicação**, and its `options` side by side, the recommended one (`rec`) marked with the word *recomendo*. A document whose `kind` is `recado` is a message rather than a question: its card has three quick answers instead, **Pode seguir**, **Não** and **Depois**, and no field. Under the questions, **Esperando você** lists the agent's work that waits for the owner, read only. How many both are is beside **Para você** and on the **Dev** button, with the panel closed too; a number that could not be read is left out. Opening it writes nothing. Where the artifact also declares `db` and its rules let the owner write the question, each of its `options` is a button and a field takes another answer (**Enviar**, or Ctrl/⌘+Enter; at most 4000 characters): either writes `answer` and `answeredAt` (the server's clock, in milliseconds) into that document, and nothing else, and the list is read again. A ready answer waits four seconds before it is sent, since nothing reopens an answered question: **Desfazer** takes it back, choosing another replaces it, and writing one stops it. The four seconds do not run while the keyboard's focus is in the card, which then also has **Enviar agora**. It goes by itself only while its **Desfazer** is in view: when the panel is closed, another tab is shown, the list cannot be read again, the card is scrolled away or the window is hidden, it is not sent, and stays chosen in its card with **Enviar**. Leaving the page sends nothing that was still waiting. An answer that could not be written is said in its card, also when the panel was closed meanwhile, with **Tentar de novo** where another try may help. What is typed is sent only by its button or the shortcut. With the focus in a card, the keys 1 to 9 choose a ready answer. A question that changed or was answered meanwhile is not written over: the panel says so and reads the list again. Any other question is shown only, and is answered in the page's own panel. The panel has four tabs and opens on the first, **Para você** (those questions), or on the one it was closed on. **Comentários** is where the owner sees what they found wrong with the page, and can write more: each comment (text, at most 4000 characters; **Enviar comentário**, or Ctrl/⌘+Enter) becomes one new document of a `dev_notes` collection, `{text, photos, status: "new", createdAt}`. Where the artifact also declares `assets`, a comment takes up to 10 pictures (PNG, JPEG, GIF or WebP, 20 MB each) from **Adicionar foto**, pasted or dropped on the panel or on the box on the page: they go up when the comment is sent and `photos` holds their asset ids; without `assets` the panel says so and the text still goes. **Comentar na página**, at the top of the panel on every tab (Alt+C too, unless the page declares `comments: true`), writes one on the page as on a whiteboard: the next click (or Enter on the focused element; Esc cancels) opens a box right there, Enter sends it (Shift+Enter starts a line), and a pin stays at the place while the panel is open. Links and buttons of the page do nothing until it is sent or given up. A pin opens the comment's card, with its pictures and where it stands; a comment pressed in the list scrolls the page to its place and opens the same card, which says so when the place is no longer there. On a narrow window the panel steps aside meanwhile. It needs no `comments` in the declaration, and these are not the page's Comments: only the owner has them. `place` holds the element's selector `path`, the point in it (`x`, `y`, from 0 to 1), a short `label` and a `detail` for the agent. The owner sees where each one stands without reloading: *Nova*, *Vista*, *Em conserto* or *Consertada*, with the agent's short reading of it (**Entendi assim**) and what was done (**O que foi feito**). The agent says so by writing `status` (`seen`, `fixing` or `fixed`), `understood`, `done` and `statusAt` into the document with its usual data tool; a `fixed` note moves to a folded history. Without `db`, or where its rules do not let the owner write `dev_notes`, the tab shows the notes and says why there is no field. The notes are the owner's whatever the `db` rules say: through the page's own database calls nobody below the owner's level reads, makes, changes or removes one, and on a site an editor's agent does not write one either. What that does not stop: a site admin, who holds the owner's level, and a script of the page itself while the owner has it open, which acts as the owner. **Andamento** shows the agent's work, read only: the documents of an `andamento` collection that have a `title` and a `status` of `voce`, `fazendo`, `fila` or `feito`, each with its `who` and `updatedAt`, and its `detail` once the card is pressed. With the panel made wide (drag its edge; it needs a window of about 1340 px or more) it is a board of four columns: **Na fila**, **Fazendo**, **Esperando você**, **Feito**. Narrower, the ones that have something are stacked and **Feito** starts folded. Each shows five first (the last five done), then **Ver mais**. Nothing is dragged: the agent moves its own cards. The tab also says when an agent last read the owner's words (the `meta/leitura` document, `{at, by}`). The server gives it to the same viewer only and under the same `db` rules, and the tab writes nothing. **Plano** shows that same work and those questions as one path, from what is done to what is planned. Each card is a point with a mark and its state in words: *Feito* (`feito`, work status only; not a verified test or owner approval), *Dúvida* (`voce`), *Em execução* (`fazendo`) or *Planejado* (`fila`). The questions are all in one point, **Perguntas**, since no document says which card a question is about; it is *Dúvida* while one is open and *Sem perguntas pendentes* otherwise. On top, *Atenção · N pontos em aberto* counts the open questions and the cards in `voce`, and is not there for none. Pressing a point goes into it, in the same place: **Dúvida do agente** (its open questions, answered with the same card and limits as in **Para você**), **Respostas registradas** (the last 50 answers; not proof of approval) and **Rascunho do que o agente entendeu** (the card's `detail`). **Voltar** or Esc comes back to the path, in the panel's own window too. The line between two points is their order, not a dependency. A plan shows at most 200 cards: past that it keeps every finished one and every one that waits for the owner (with at least the newest finished one when those that wait fill it), cuts what is in progress or planned first, and says how many it left out. The button is there with or without questions. The focus moves to the panel when it opens; Esc there closes it and gives the focus back to the button. Only the owner gets it, and only while the artifact is private: editors, viewers, commenters, a site admin who does not own the artifact, share-link guests and anonymous visitors never get the button, and nobody does, the owner included, while the artifact is public or shared by a link (its own, or one of a folder it is in). The server refuses the list and the answer in each of those cases, and taking `dev` out of the declaration turns the panel off again without touching the page. This computer's own view is its owner's, so it shows the panel there; a snapshot of the page never does. If the questions change while the panel reads them page by page, it reads the list again from the top, so none shows twice or is passed over. When the panel is taken away while open, what it showed is cleared and the focus goes back to the page. The panel's labels are in Portuguese for now.
- **On a site too**: a page published to a site (self-hosted Node, or Cloudflare) runs there for everyone it is shared with, each person on a page host of their own; the database, comments and uploads sync both ways with this computer.

## How to use (for users)

```text
/open-artifacts page a unit converter for cooking measures
/open-artifacts page a team lunch poll that remembers everyone's vote
/open-artifacts page a small memory game with emoji cards
```

Ask in plain words too ("make me a widget", "做个小游戏"): with no type word, the agent's quickstart picks `page` when nothing else fits.

### Bring a page over from claude.ai

A page Claude made on claude.ai without a type (an HTML artifact) is one self-contained document, so Open Artifacts can make a local copy of it as a page. On claude.ai, share the page with anyone who has the link and copy the link from its Share menu (`https://claude.ai/artifact/<id>`). Paste it to your agent ("import this: https://claude.ai/artifact/…"), or run:

```bash
open-artifacts import https://claude.ai/artifact/<id>                      # into your Open Artifacts folder
open-artifacts import https://claude.ai/artifact/<id> --folder ./quiz      # into a folder of your choice
```

Without an agent, paste the link into **Import from link…** in the home page's **+** menu (`open-artifacts open`; in
Open Artifacts Desktop the tab bar's **+** menu, or **File > Import from Link…**) and choose **Make a copy**: the copy goes into your Open Artifacts folder and
opens. When it leaves something out, the dialog says what before the copy opens, and **Open** opens it. Another kind
of claude.ai artifact is refused in the dialog, which says how to bring a Claude doc, sheet, whiteboard or dashboard over instead.

- The copy is a new page artifact of this computer, named from the page's `<title>` (`claude-page` without one); an agent opens it for you. Changing it changes nothing on claude.ai.
- The page must be shared publicly, with anyone who has the link; otherwise the copy is refused (`not_found`). Ask its owner to share it that way.
- What comes over: the document claude.ai serves, as the copy's `index.html`, without the runtime claude.ai puts into it (the block from `<!-- frame-runtime -->` to `<!-- /frame-runtime -->` right after `<head>`). A page written without a `<head>` of its own keeps the one claude.ai wraps it in. Pictures and files it loads from claude.ai's uploads (`/_blob/<id>`) become the copy's own uploads; one claude.ai no longer has is left out, and the answer names it. Here the page runs on this computer's runtime: `window.claude` is the same object as `window.openArtifacts`.
- What does not: the capabilities the page declared on claude.ai and the data it stored there, and comments. A page that calls `use()` gets `null` for every capability until capabilities are declared here: the answer says so in a note, and an agent declares the ones the page needs ([The `capabilities` argument](#the-capabilities-argument)).
- Fonts claude.ai serves to the page through its runtime do not come over: text set in them shows in another font.
- Pages, [design canvases](design.md#bring-a-design-over-from-claudeai), [slide decks](slides.md#bring-a-deck-over-from-claudeai) and [design systems](design-system.md#bring-a-design-system-over-from-claudeai) copy this way. A Claude doc, sheet, whiteboard or dashboard is refused (`unsupported`): its content stays on claude.ai, and what its link shares is only Claude's editor. The answer says how to bring it over instead ([Docs](docs.md), [Sheets](sheets.md), [Whiteboard](whiteboard.md), [Data](data.md)). Another kind is refused too, and the answer says what it is.
- `https://claude.ai/code/artifact/<id>` and the page's content address (`https://<uuid>.frame.claudeusercontent.com/…`) work too; anything after `#` or `?` is ignored.
- Nothing of yours is sent: no sign-in, no cookie. Any failure writes nothing. When claude.ai asks for a check that only a browser passes, the copy cannot be made just then (`download_failed`): try again later.

## How to use (for agents)

- **Type ID**: `page` (`type_url: "open-artifacts://type/page"`)
<a id="tasks"></a>
- **Tasks**: an artifact of any type has its own tasks, numbered `T-1`, `T-2`…, each with a title, a state (`aberta`, `fazendo`, `feita`), who created it and a history. An agent opens one before it changes the artifact, comments on it as it works and finishes it, with `ArtifactComments` (`task_create`, `task_comment`, `task_finish`, `task_reopen`, `task_list`); the first comment of an agent moves a task from `aberta` to `fazendo`.
  - The server writes the history in the same write as the change, with the state before and after. No tool and no page can edit or remove an entry, and the file is refused to every publish and sync. Whoever can change files on the computer that holds the artifact can still change it there.
  - Each entry says who acted as the server knows it: the owner, another person, or an agent's connection, with whose it is. The name an agent gives itself (`as`) is a label beside that, never instead of it.
  - Who may edit the artifact changes its tasks; who may comment reads them; anyone else gets nothing. Copies and archives for other people do not carry them.
  - In the Dev panel (`dev`), the top of **Andamento** lists them: **Nova tarefa** opens one, a task opens to its history, **Comentar**, **Concluir** and **Reabrir** act on it, and **Feitas** folds the finished ones. An artifact without the panel has tasks only through the tool, for now.
  - For a published artifact the site holds the tasks: a linked computer's agent writes them there, and this computer's own view only shows them. The first publish takes the tasks the artifact already has along.
- **Storage model**: the folder itself. `<root>/index.html` is the page; other files beside it are served by relative URL. `<root>/db/` holds the database (one JSON file per document), `<root>/_blobs/` uploads, `<root>/comments.json` comments, `<root>/_tasks.json` the [tasks](#tasks). The declared capabilities are kept in the artifact's record and in `<root>/.artifact.json`.
- **Runtime**: served by `frame-host` in page mode, on the artifact's own origin (`<id>.frame.localhost`). The type folder has no `index.html`; its manifest says `openArtifacts.style: "page"`.
- **From claude.ai**: a link to a page shared publicly on claude.ai becomes a page artifact with `Artifact {action: "import", source: "https://claude.ai/artifact/<id>"}`, with no capabilities declared. When the result's `notes` say the page asks for capabilities, declare the ones it uses (`Artifact {action: "publish", url, capabilities: {…}}`); the notes also name any upload left out ([Bring a page over from claude.ai](#bring-a-page-over-from-claudeai)).

### Workflow & commands

| Task | Under daemon (MCP tools) |
| --- | --- |
| Create, declaring capabilities | `Artifact {action: "publish", type_url: "open-artifacts://type/page", title, capabilities: {"db": true}, open: "after_first_write"}` |
| Write the page | Your file tools into `root`, or `Artifact {action: "publish", url, files: {"index.html": "…"}}` |
| Change the declaration | `Artifact {action: "publish", url, capabilities: {…}}` (files may be left out) |
| Read or write its database | `ArtifactData {action: "list" \| "get" \| "set" \| "batch", url, …}` |
| Look at it | `Artifact {action: "call", url, name: "snapshot", args: {width?, height?, scheme?}}` |
| Answer comments | `ArtifactComments` |

There is no standalone type CLI: a page needs the daemon to be served.

### The `capabilities` argument

| Given | Means |
| --- | --- |
| left out | Keep the current declaration. |
| `{}` | Declare none: only `artifact` and `permissions`. People can still comment. |
| `{"comments": false}` | No Comments button on this page. |
| `{"db": true, "assets": {}}` | The whole set from now on (replaces the previous one). |

`capabilities` is only for page artifacts: any other type answers `invalid_argument`. Values are `true` or an object of options (`false` declares nothing; `comments: false` also takes the Comments button away). The result of `publish` repeats the declaration in `capabilities` and, in `notes`, names any capability that only answers with an error here (`tts`, `paste`, and `mcp` declared as `true` alone), a declared connector this computer has not set up, or a capability that does not exist.

Capabilities served on this computer: `db`, `artifact`, `assets`, `downloads`, `comments`, `user`, `room`, `permissions`, `network`, `sample`, `mcp`. With `sample` declared, `await sample(prompt)` asks one of the person's model sources to write; the person allows each page first in a dialog the first call opens, and until then calls reject `not_granted`. `{"sample": {"images": true}}` also lets a call carry pictures, which the page side makes smaller before they leave. `permissions.state('sample')` tells whether the page may call without asking, `permissions.request('sample')` asks ahead of a call, and `permissions.manage()` opens the person's AI models panel; there, refusals of the same code in the same minute show as one row with ×N. An agent app's command line that can still read files while it writes (Codex, Cursor) can be allowed for one page at a time only, and is never picked first. On a site, `sample` uses the viewer's own key, added in the same dialog and kept in their browser; a site set to `OA_SAMPLE=off` answers `tools_unavailable` ([Hosting](../hosting.md#pages-and-editors-that-ask-a-model)). With `mcp` declared tool by tool (`{"mcp": {"servers": [{"server": "github", "tools": ["search_issues"]}]}}`, or `host:<name>` for a connector an agent app lends), `mcp.callTool(server, tool, input)` calls a tool of a connector you set up; `listTools`, `describeTool`, `watchTool` (polls, never asks) and `invalidate` are there too, and read-only answers can be cached in the view. You allow each connector for that artifact only, on its first call, in a dialog that lists its declared tools, and you confirm each call of a tool the connector does not mark read-only (once, always for that tool, or for every declared tool), seeing its whole arguments and their size; arguments over 64 KB are refused (`bad_request`) without a dialog. One confirmation of an artifact is open at a time. "Don't allow" has the focus, and a refusal rejects `not_granted`; for 30 seconds after "Don't allow" that tool is refused again without asking. An artifact runs 4 connector calls at once, 16 more wait, and 3600 run an hour; past them a call rejects `rate_limited`. The panel is then called **AI models and connectors**: it lists the connectors the page may use, with call counts (never arguments or results), and **Stop allowing**. `permissions.state('mcp:<server>')` tells without asking. On a site connectors are not served: every call rejects `server_not_connected`. With `network` declared, `await network.origins()` lists the external origins granted by the host to the type. The built-in page type has an empty list. Database snapshots are immutable, and unchanged documents keep their identity across listener updates. What each one does is in `artifact-types/page/artifact-type/reference/capabilities.md`, with TypeScript declarations beside it.

### On a site

A page goes to a site (`open-artifacts publish <id>`, publishing by itself, or `Artifact share {cloud}` where the
person lets agents publish) when the site runs pages: its Link `hello` says `features.pages`. An older site, or one in
single-domain mode (`OA_CONTENT_SAME_SITE`), refuses it with `unsupported`, and the page stays on this computer. The
Cloudflare host runs pages as the Node site does ([Page artifacts](../hosting-cloudflare.md#page-artifacts)).

- **Where it runs**: the artifact's content host frames the inner shell (`art-<id>.<content domain>/page/<page token>/`),
  and the inner shell frames the page on a page host of the viewer's own, `art-<id>--<opaque>.<content domain>`. The
  page host serves the page's files, read only; every write and capability call goes through the inner shell.
- **Levels**: viewer reads, commenter also comments, editor also writes the database and the page's files (frame level
  `admin`), owner does everything. `db` rules apply as here. Guests are marked as guests; the page learns names and
  emails only as the `user` declaration allows.
- **What syncs**: `index.html` and the files beside it, `db/`, `comments.json` and `_blobs/`, both ways. The
  declaration travels on its own: a change made here goes to the site, and one the owner makes there (the site's MCP,
  owner only) comes back; open pages reload with it.
- **Network**: the site's `OA_PAGE_NETWORK` decides it for every page: `self` (default), the page's own origin only;
  `https`, any https origin too, and `network.origins()` then answers `["https:"]`. `OA_PAGE_CDN_ORIGINS` lists CDN
  origins scripts, stylesheets and fonts may also load from (unset by default). On this computer the built-in page
  type runs without this policy, so a page that loads from a CDN works here and may not on a site.
- **Not on a site**: snapshots (pictures) are made on this computer from the working copy, as for other types. An
  agent on the site's MCP gets an address to open in its own browser instead ([below](#on-a-site-an-address-instead-of-a-picture)).

### Key rules for agents

1. Write one self-contained document: inline CSS and scripts or put them in files beside it; a CDN may not load.
   A write of any `.html` file of the page answers `notes` naming the scripts, ES modules (import maps and inline
   `import`s included) and stylesheets it loads from other sites, by origin, and the addresses with no exact version
   (`@latest`, a major only, none): pin `name@1.2.3`, or ship a licensed copy beside the page. An address is named
   by origin and path only (no query, fragment or user info). On a site, the hosted MCP's write answers the same
   notes, naming the CDNs the site allows (`OA_PAGE_CDN_ORIGINS`) and the origins the HTML loads from that are not
   among them. An HTTPS origin outside the list loads there only where pages may reach any HTTPS origin
   (`OA_PAGE_NETWORK=https`); a plain `http://` origin stays unavailable on a site either way, and its note says so.
   A site's notes read at most the first 1 MB of each file. The notes read the HTML as text and are a conservative
   hint, not an integrity check: an exact version does not vouch for the bytes served (an `integrity` hash does), and
   what code loads at run time, CSS `@import`, fonts and images are not seen.
2. Give it a `<title>`.
3. Ask for each capability with `await window.openArtifacts.use(name)` and handle `null`.
4. Keep state that must last or be shared in `db`, not `localStorage`.
5. Never write `.artifact.json`, `db/`, `history/`, `comments.json` or names starting with `.` or `_` yourself.
6. `artifact.publish(html)` from the page replaces `index.html` only if nobody else changed it since that view loaded (else `conflict`); every view reloads. A page that sends its own `outerHTML` gets back the file it was written as: the runtime served in its `<head>` is not saved.
7. Design it: nothing styles a page for you. Read the type's `artifact-type/reference/design.md` before writing the page (start from the subject and its real content, colour and type as tokens with a dark set, system fonts or font files beside the page, works from 360px wide, complete when loaded, designed loading and empty states), `diagrams.md` before a drawn figure and `charts.md` before a chart.
8. Look at it once before handing over: `Artifact {action: "call", url, name: "snapshot", args: {width: 400, height: 900, scheme: "dark"}}` returns the path of a PNG of the page (see below); also one read of what the page stored, and `name: "info"` for its files and declaration.

### A picture of the page (`snapshot`)

`Artifact {action: "call", url, name: "snapshot", args?}` draws the page in headless Chrome on this computer and answers `{image, width, height, scheme, bytes, outline, problems, note}`; `image` is the path of a PNG under `<root>/_agent/snapshots/` (the last 20 are kept). `outline` lists the page's landmarks in that view (headers, sections, headings, tables, forms, images, buttons), each with its place, size, type style and words; `problems` lists what a person would see is wrong: script errors, sideways scrolling and text cut off by the box it is in. A page whose shell did not answer gives neither. Every artifact of a page-kind type has it, your own types included.

| Argument | Values | Default |
| --- | --- | --- |
| `width` | 320 to 3840 | 1440 |
| `height` | 240 to 2160 | 900 |
| `scheme` | `light` or `dark` (the page's `prefers-color-scheme`) | `light` |

- **It only reads.** The snapshot is a visitor of its own with your view of the page: it can read the database, files and comments, and every write is refused. A page that writes as it loads (a visit counter, a seed) shows that write refused in the picture, where you would see it succeed.
- **Nobody sees it.** It is no participant for other open views, reloads none of them, wakes no agent, and its pictures are not served, archived, duplicated or synced to a site.
- **It does not wait forever.** The picture is taken once the page has drawn; an artifact with no `index.html` is pictured with its empty state, and a page that has not started within 8 seconds with its "did not start" card.
- **This computer only.** It needs Chrome, Chromium or Edge (`OPEN_ARTIFACTS_CHROME` names another); without one the answer is `unsupported`. A page published to a site is drawn from its working copy here; a site makes no pictures.

#### On a site: an address instead of a picture

An agent connected to a site's MCP gets `{page_url, expires_at, expires_in, width, height, scheme?, read_only, next, shows, note}` from the same call. It opens `page_url` in its own browser, sets the window and colour scheme itself, and looks. A page has no `check`: an agent with no browser reads the files, runs `info` and says it did not look.

| | |
| --- | --- |
| Who gets one | An agent connection with `artifacts.read` whose person is the page's owner or an editor. A viewer or commenter gets `not_granted`; an artifact of a type published to the site gets `unsupported`. |
| How long | 5 minutes, with no grace, on the address and on the page host it loads the page from. Sooner when that person stops being an editor or everyone is signed out, and within 10 seconds of the agent's connection being revoked. |
| What it reads | That one page: its files, uploads whose id the page knows, and the database rows a `view` visitor may read. Rows kept to `interact`, `admin`, the owner or one person are missing. |
| Who the page sees | An anonymous guest at level `view`. Not who asked, not who else can open the page or has it open. |
| Never | Write to the database, upload, publish, rename, comment, send to a room or an agent, call a model or a connector, open an event stream, or open another artifact. |

Whoever has the address can read that much until it ends, so an agent keeps it to itself. Answers carry `Cache-Control: no-store` and `X-Robots-Tag: noindex`. The page's own scripts run as for any viewer, under the same CSP and sandbox: on a site with `OA_PAGE_NETWORK=https` they may reach other sites.

### Design guidance

The type ships three short guides in `artifact-type/reference/`, beside `capabilities.md`, that the agent reads when the page calls for them:

| File | Covers |
| --- | --- |
| `design.md` | How much design a request wants, starting from the subject, tokens and both themes, type without remote fonts, layout down to phone width, the first frame and its loading, empty and cannot-save states, pages people operate, motion, wording, the looks a generated page falls into, changing an existing page. |
| `diagrams.md` | When a figure is worth drawing, what to draw (the mechanism, the difference between options, labelled arrows), and how to hand-write it as inline SVG that follows the theme. |
| `charts.md` | Whether it is a chart at all, the form for each job, one honest scale, marks, colour by job with a second signal beside colour, hover and accessibility, drawing without a remote library. |

You can ask for any of it by name ("make it less generic", "add a diagram of the flow", "chart the votes by day").

### Comments sent to the agent

A page can register a listener with `comments.onSendToAgent(fn)`. Listeners run in registration order. Return `{ handled: true, reply }` to finish a send on the page, or `{ reply }` to let the comment go on to the agent. When no listener handles the send, the first nonblank reply (up to 500 UTF-8 bytes) is kept. The agent and the saved thread get the person's own comment, nothing the page adds.

### Importing capabilities from an ES module

A page module can import a capability by name. A declared database supplies its synchronous document and collection builders immediately.

```js
import db from '/_/openartifacts:db';
import use, { at } from '/_/openartifacts:use';

if (db.available) {
  const doc = db.collection('votes').doc('first');
  const stop = doc.onSnapshot(snapshot => render(snapshot.data()));
  window.addEventListener('pagehide', stop, { once: true });
}
const room = await use('room');
if (room.available) room.on('vote', renderVote);
```

`at(name)` returns a stable reference synchronously. The default `use(name)` waits for the frame handshake and resolves to that same reference. Use `available` to check this viewer's declaration and grant. Calls on an unavailable reference reject with `not_granted`. `sample` is the one reference that is itself a function: `import sample from '/_/openartifacts:sample'` can be called as `await sample(prompt)` (and `sample.json(...)`) before the handshake too; such a call waits for the grant. An explicit contract can be requested with `/_/openartifacts:db@0.2.92` or `at('db', {contract: '0.2.92'})`. The host accepts its current contract exactly. The page's existing `window.openArtifacts.use(name)` still resolves to its namespace or `null`.

A page written before the rename keeps working: `/_/openartifact:<name>` imports the same module as
`/_/openartifacts:<name>`, and `window.openArtifact` is the same object as `window.openArtifacts`.

TypeScript pages can import `at` and the default `use` from `@openartifactsai/server-sdk/frame/imports`. To use that specifier directly in a browser, place this import map before the page's module scripts. Both names then resolve to the host's accessor.

```html
<script type="importmap">
{"imports":{"@openartifactsai/server-sdk/frame/imports":"/_/openartifacts:use"}}
</script>
```

Check `ref.available` before using synchronous members such as `db.collection()`. The SDK types describe this host's page capabilities, including immutable database snapshots and the nullable sender identity in room events. Import `FramePageRuntime` from `@openartifactsai/server-sdk/frame/page-api` as a type when passing the injected runtime to a page component.


### Experimental localized draft preview

The development-only static draft host (#389) accepts an inert body fragment with explicit unique target IDs. It previews leaf text and hex colors in a separate script-disabled, network-denied iframe, without saving or reloading the live artifact. Unsupported markup and external dependencies are refused. The normal publish, snapshot, permission and revision contracts remain unchanged; no user-facing or MCP draft action is exposed yet.
