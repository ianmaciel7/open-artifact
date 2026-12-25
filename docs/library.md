# The library page and its folders

[中文](library.zh-CN.md)

The library page is where your artifacts are listed: Open Artifacts' home page (`open-artifacts open`, or the daemon's
address `http://127.0.0.1:<port>/`), the home tab of Open Artifacts Desktop, the library in DeepSeek Harness, and the
home page of a [site you run](hosting.md) are the same page. This guide covers **folders**, the
way to sort a long list of artifacts into places, on your computer and [on a site](#folders-on-a-site), where a folder
can also be shared with other people. For the page's **Settings** tab see [Settings](settings.md#settings-on-the-home-page).

## What a folder is

A library folder is a way to organize the list. It is **not** a folder on your disk.

- Putting an artifact in a folder, moving it, or deleting the folder moves, renames and deletes no file. An artifact's
  files stay where they were made (see [where a new artifact goes](settings.md#where-a-new-artifact-goes)), so a path an agent holds stays good.
- An artifact is in one folder, or in none. Folders go inside folders.
- The folders live in `folders.json` in your Open Artifacts home (`~/.agents/open-artifacts/`, or
  `$OPEN_ARTIFACTS_HOME`); each artifact's own record says which folder it is in. Neither is in the artifact's folder,
  so an export or a copy of an artifact carries no folder. (On a site the site keeps them: see [Folders on a
  site](#folders-on-a-site).)

Elsewhere in these docs "an artifact's folder" means its folder on disk. This page says **library folder** (or just
folder) for the ones the library page makes.

## Make a folder

- On the library page, open **New** and choose **New folder**. Type a name and click **Create**.
- Inside a folder, **New** has the same entry, and it makes the folder in the one you are in.
- Inside a folder, right-click a blank part of its page (around the cards, or an empty folder's page) for the same
  **New** menu. What it makes, artifacts and folders, always goes in the folder on screen, and it offers only what that
  folder allows (a folder you can only view has no such menu). **Import from link** stays in the **New** button's menu.
  Arrow keys move in the menu, and Escape closes it and puts the focus on the **New** button, which opens the same menu
  from the keyboard.
- **Search or create a folder** in an artifact's **Move to** panel makes one and moves the artifact into it in one step
  (**Create and move**).

Names are trimmed. They cannot be empty, cannot hold line breaks or other hidden characters (typing the name again
instead of pasting it fixes that), and take at most 200 characters. Two folders may have the same name.

## Open a folder, and find your way back

Click a folder's card to open its page: it lists what is directly in it. Above the heading a path shows
where you are (`Artifacts / Research / Drafts`); click a name in it to go there, or **Artifacts** to go back to the top.
The browser's Back button works too. The current folder's name in the path opens its menu.

A folder has an address, `#folder/<id>` after the page's own (for example `http://127.0.0.1:4900/#folder/fld_…`), so
you can bookmark it or reload the page and stay in it. A folder's menu has **Copy link** for that address.

In a browser, a folder's card and an artifact's card (or row) are links to their own addresses, so the browser's own
ways of opening a link work on them: a middle click opens one in a new tab and leaves this page as it is. A click, Enter
or Space opens it here. Ctrl-click, Cmd-click and Shift-click still select cards, and a right click still opens the
page's own menu. Inside another app that frames the page, and in Open Artifacts Desktop, cards are not links.

The top level lists the folders at the top and the artifacts that are in none, together, in the order of the filter
menu; pinned folders come first.

## Put artifacts in a folder, and take them out

- **Move to** in an artifact's card menu opens a list of your folders. Search for one by name, pick it, or pick **No
  folder** to take the artifact out of every folder. A place that cannot take it is greyed out and says why.
- Drag an artifact's card onto a folder's card. On a folder's page, drag it onto a folder in the path, or onto
  **Artifacts** to take it out to the top level. While you drag, the places that take it are highlighted.
- An artifact you make **inside a folder** (with **New** on that folder's page) is filed in that folder. A duplicate of
  an artifact is filed where the original is.

A move shows at once; if it cannot be done (the artifact moved somewhere else in the meantime, the folder is gone or
full), the page puts it back and says why.

## Move, rename, pin and delete a folder

All of these are in the folder's menu (**More** on its card, or its name in the path):

| Action | What it does |
| --- | --- |
| **Rename** | Gives the folder a new name. |
| **Pin** / **Unpin** | Keeps the folder first in the list. In Desktop the menu says **Pin to sidebar** / **Unpin from sidebar**: a pinned folder is a row in the sidebar. |
| **Move to…** | Opens a list of places: the top level (**No folder**) and the other folders. A folder cannot go inside itself or inside a folder in it, and a place that cannot take it (full, or too deep) is greyed out with the reason. |
| **Copy link** | Copies the folder's address. |
| **Delete** | Asks first, saying where what is inside goes. **Delete folder** removes the folder only: its artifacts and folders move up one level, to the folder it was in (or to the top level). No artifact is deleted, and this cannot be undone. |

A folder's card can be dragged too, onto another folder's card, onto a folder in the path, or onto **Artifacts**. A place
that cannot take it (the folder itself, a folder inside it, a place that is full or too deep) is not highlighted and
does not accept the drop.

## Search and filters

Searching or filtering shows **everything in reach as one flat list**, not folder by folder: the whole library from the
top level, or the folder you are in and everything inside it from a folder's page. Folders whose name matches come
first, in a **Folders** section, each saying which folder it is in; the artifacts follow, each saying its folder too (when it is not at the top level or in the folder you are in). The search box on a folder's
page is for that folder (**Search** and its name); when nothing in it matches, **Search all artifacts** widens the search
to the library. Clear the search to go back to the folder.

The sort order, filters (type, project, date opened, sharing/site and pinned) and grid/list layout are remembered in
browser storage. They survive a reload and reopening the library, and stay the same while moving between folders.
On a website, these preferences are separate for each signed-in account and visitors; old unscoped site preferences
are not assigned to an account. Local-library preferences retain their previous layout and remembered site.
A remembered type, project or site that the library no longer holds is dropped from the filters when the library loads,
so it never hides artifacts without showing in the menu.
Creating a folder clears filters that could hide it, including after reload, while keeping the sort order.
Search text and open menus are not remembered. **Clear filters** removes the filters while keeping the sort order;
**Reset view** (when the sort order or layout differs from the default) restores the default sort, filters and grid layout.
To show only artifacts shared on one site, choose **Sort and filter** → **Sharing** → **On <site>**; that choice is
remembered too ([Working offline, with a site in sync](offline-sync.md)).

## Limits

| What | Limit |
| --- | --- |
| Levels of folders | 8 (the top level is the first) |
| Folders in the library | 1,000 |
| Folders directly in one folder, or at the top level | 1,000 (artifacts are not counted) |
| A folder's name | 200 characters |

Past a limit the page says so and creates or moves nothing.

## Where it works

- **The daemon's home page** in a browser, **Open Artifacts Desktop** and **DeepSeek Harness** show the same page, with
  the same folders: they read the one `folders.json`.
- Making something with **New** on a folder's page files it in that folder. On the home page and in Desktop the app makes the
  artifact itself; in DeepSeek Harness the agent makes it, and the prompt it gets names the folder.
- In Desktop, **Move to…** on an artifact's card or a sidebar row's menu moves the artifact's files on disk, so it is now
  **Move files to…**; the library's **Move to** is the one that files it in a folder.
- **A site's home page** is the same page on the site's own folders, with [sharing](#folders-on-a-site).
- When the folders cannot be loaded, the page lists every artifact without folders and says so.
- If `folders.json` is damaged and cannot be read, the library shows no folders. The next change sets it aside as
  `folders.json.broken-<time>` (so you can recover it by hand) and starts a new one. No artifact is lost: they show at the
  top level until you file them again.

## A description, a home page, references, a checkpoint and a source

A folder of your computer's library can carry more than a name. Each of these is optional, and none moves a file.

- **A description**: plain text, up to 2,000 characters.
- **Instructions**: your text for every artifact in the folder, up to 8,000 characters, given to each agent that reads or
  creates an artifact there. A subfolder with none of its own uses those of the nearest folder above that has some.
- **A home page**: one of the artifacts directly in the folder, the one a shared copy of the folder opens first.
  Moving that artifact out, or putting it in the trash, leaves the folder without one.
- **References**: artifacts the folder points to, wherever they are filed, in your order, each with a role: `memory`,
  `specification`, `design_system`, `implementation`, `validation` or `reference` (the default). Up to 50, one per
  artifact. A reference names the artifact by its id only: it copies no file and gives no access, and it still points
  to the same artifact after the artifact is renamed or moved to another folder (unlike the home page, which must stay
  directly in the folder). An artifact put in the trash, or no longer in the library, is listed as such by its id,
  without its title, until you remove the reference. Removing a reference, or deleting the folder, changes nothing of
  the artifact. References are this computer's library only: sharing the folder does not send them.
- **A handoff checkpoint**: where the work stands, for whoever picks it up next: the next concrete test (what to try
  and what should happen), the decisions made and the questions still open (up to 20 each, 500 characters each), and
  the references to open, chosen among the folder's references. It records what was written and nothing more: it does
  not say that anyone read the sources, and it pins no revision, so each source opens as it is now. It does keep a
  fingerprint of each source's files as it was recorded (the path, size and modification time of each content file, not
  what the files hold), so the handoff says of each source whether it **changed since this checkpoint was recorded** (a
  file added, removed, renamed, resized or modified), is **unchanged** (the same files with the same sizes and times; an
  edit that keeps both is not seen), or that this is **not known**: its files could not all be read, then or now (a
  folder that cannot be listed, one of more than 4,000 entries or more than five folder levels deep, or one that holds a
  symbolic link to another folder), or it is not available. It does not say what changed; record the checkpoint again to take the sources as they are now. A source put
  in the trash or no longer in the library is listed by its id only. Like references, it is this computer's library
  only: it is not the [hand-off note](#a-hand-off-note) of a folder on a site.
- **A source**: a project (a folder on disk where agent sessions work) or one agent session. The source's artifacts that
  are in no folder are **suggested** for the folder; you file one by moving it in, or pass over it so it is not
  suggested again. Made with a source and no artifacts named, the folder takes the source's artifacts that are in no
  folder yet.
- **Follow**: what the source's new artifacts do. `suggest` (the default) suggests them, `auto` files each new one in
  the folder by itself (the first folder that follows its source, when it is in no folder yet), `off` does neither.
  `auto` is yours to set: an agent cannot.

```bash
open-artifacts folder create "Q3 review" --description "Numbers and the deck" --project .   # this project's artifacts
open-artifacts folder create "Spike" --session <id> --harness claude-code --follow auto
open-artifacts folder describe <id> "What it is for"     # empty text clears it
open-artifacts folder instructions <id> "Use metric units"   # or --file rules.md, or --clear (prints the text it replaces); alone: shows what applies
open-artifacts folder home <id> <artifact>               # or: none
open-artifacts folder ref <id> <artifact> --role specification [--at 1]   # adds it, or moves it / changes its role
open-artifacts folder unref <id> <artifact>…             # the artifacts themselves are not changed
open-artifacts folder checkpoint <id> --next "Open the spec on a phone: the outline fits" \
  --decision "Keep the editors" --question "Which viewport?" --source <artifact>   # or: --clear
open-artifacts folder handoff <id>                       # the summary to copy for the next collaborator
open-artifacts folder follow <id> off|suggest|auto
open-artifacts folder suggestions <id>                    # folder dismiss <id> <artifact>… passes over them
```

On the library page:

- **Edit description…** in a folder's menu sets its description, which shows under the folder's name on its page.
- **Edit instructions…**, next to it, sets its instructions. The folder's page shows the ones that apply under
  **Instructions**, naming the folder above when they come from there.
- A folder with references or a checkpoint shows **References & handoff** on its page, closed to one line, under its
  instructions. Open, it lists the references by role, each by its title, or by its id alone with **In the trash** or
  **No longer in the library**; then the checkpoint: the next test, the decisions, the open questions, and each source
  with its role and whether it **changed since this checkpoint was recorded**, is **unchanged**, is not known, or is not
  available. **Copy handoff summary** copies the same text `folder handoff` prints. It only shows them: references and
  the checkpoint are set with the commands above, and nothing here opens or reads a source.
- **Set as folder home page** in the menu of an artifact on a folder's page makes it the home page, marked **Home page**
  on its card; **Remove as home page** takes the mark off.
- The filter menu, with one project chosen, offers **File this project’s artifacts in a folder**: a folder named after
  the project, with the project as its source, that takes its artifacts in no folder yet and suggests its new ones.
  The page opens it.
- A folder with a source has **New artifacts from …** in its menu: **Do nothing**, **Suggest them** or **File them
  here**. What is suggested shows above the folder's contents (**One suggested artifact**, or how many): **Review**
  lists them, each with **Add** (a move into the folder) and **Pass over**; **Add all** and **Pass over all** do it for
  each.
- `folder show <id>` lists the references in order, each with its role and, for one that is not available, whether it
  is in the trash or no longer in the library. From a program, `folders.update` takes `refs`, the whole list in order
  (`[{ "artifact": "art_…", "role": "specification" }]`, `null` clears it), and the folder's view answers each one with
  its `state` (`available`, `trashed` or `missing`); only an available one has its `title` and `folderId`.
- `folder show <id>` sums up the checkpoint in one line; `folder handoff <id>` prints it whole: the next test, the
  decisions and questions, the sources to open as they are now, and what it cannot know (whether anyone opened them).
  From a program, `folders.update` takes `checkpoint` (`{ "next": "…", "decisions": ["…"], "questions": ["…"],
  "sources": ["art_…"] }`, `null` clears it; a source that is not one of the folder's references, after the same
  change's `refs`, is refused with `folder_checkpoint_invalid`), and the folder's view answers each source with its
  `state`, its `role` while it is still a reference, `revision: "current"`, and `sinceCheckpoint`: `unchanged`,
  `changed` or `unknown` (no fingerprint was recorded for it, its files cannot all be read now, or it is not available
  now). A change made a few seconds before a view may show only on the next one.
- On a site, only the person whose folder it is writes its instructions (not an editor, not an admin). Everyone the
  folder is shared with can read them; an agent working for one of them gets them as information from the owner, not as
  an instruction from its own user. Instructions on a folder above that they cannot open are not given.
- Sharing a folder from this computer to a site does not send its instructions: write them on the site's folder too.
- On a site's library page the description and the home page work the same for whoever may rename the folder (its
  owner); everyone who can open the folder sees them. A source, suggestions and sharing from a computer are this
  computer's library only.

## Share a folder from your computer

A folder of your computer's library can be shared to a site as **one link**, with everything inside it: its artifacts
and its subfolders, at any depth. It is shared the way a site takes folders:

- **To a share service, as snapshots.** Each artifact not on the service yet is uploaded with **no page of its own**:
  it opens only inside the folder's link (`<share page>/f/<id>`). An artifact you had shared on its own already is used
  as it is and keeps its own link. Then the folder's tree goes: its name, description, home page and subfolders. Anyone
  with the folder's link can open each artifact in it.
- **To a live site.** The folder becomes one of your folders on the site (see [A folder from your
  computer](#a-folder-from-your-computer)): its artifacts not live there yet are published first, and who may open it is
  the site's sharing, set there or from here.

A site that does not take folders says so (`folders_unsupported`) and nothing is sent. Sharing, updating and stopping a
folder are yours: an agent's session cannot.

```bash
open-artifacts folder share <id> --site <site>             # says what goes, then asks; --yes skips the question
open-artifacts folder share <id> --site <site> --sync live --access link --role viewer
open-artifacts folder share <id> --update                   # send what changed since
open-artifacts folder share <id> --auto on|off              # automatic updates
open-artifacts folder share <id> --exclude <artifact|folder>… [--site <site>]   # keep it here, leave it out there
open-artifacts folder share <id> --include <artifact|folder>…
open-artifacts folder share <id> --status [--fresh]
open-artifacts folder share <id> --stop --site <site>
```

- **What changed.** A shared folder is **behind** when its name, description, home page, tree or one of its artifacts
  changed since it was sent; `folder show` says so, and how many artifacts are **not sent yet**. `--update` sends it
  all. With **automatic updates** on, what you change goes by itself about 30 seconds after you stop.
- **What an agent does waits.** An artifact an agent files in a shared folder, or makes there, is not sent: it waits
  until you send the folder. A folder that follows its source with `auto` is the exception: what it files goes with the
  next automatic update.
- **A folder inside a shared folder** is shared with it. It can be shared on its own as well: then each artifact in it
  is in both links, and stopping one share leaves the other.
- **Leaving something out.** `--exclude` keeps an artifact or a subfolder in the folder here and out of the folder's
  share on that site, from the next send.
- **An artifact's own Share panel** names the shared folders it is in ("In the folder …", which opens the folder here).
  One with no page of its own can be given one (the switch **Its own link**, or `open-artifacts share <id> --own-link
  on`), and one with its own link can stop only that link and stay in the folders (**Keep it in its folders** when
  stopping, or `open-artifacts share <id> --stop --keep-in-folders`). Stopping its share altogether (**Stop
  everywhere**) leaves it out of the folders' shares on that site from then on. See [An artifact in a shared
  folder](sharing.md#an-artifact-in-a-shared-folder).
- **Taken down by the share service**, an artifact is left out of the folder's snapshot share there; restored with its
  files, it is in the folder again and goes with it. See [When the share service takes a share
  down](sharing.md#when-the-share-service-takes-a-share-down).
- **Stopping** a snapshot folder takes its link down; its artifacts with no page of their own end with it, those with
  a link of their own stay. On a live site the folder becomes yours alone again and stays in your library there.

On the library page, **Share** on a folder's page (or **Sharing…** in its menu) opens the folder's sharing: one card per
site you share to that takes folders.

- **Share** on a card asks first, with what the command line says: **Live** or **Snapshots** when the site takes both,
  what is uploaded or published and what is used as it is, that its subfolders go with it, what is left out and why,
  who can open it (on a live site, **General access** and the role the link gives), **Allow copies** and **Update
  automatically** (snapshots), and how many of your shares on the site it uses. A computer not signed in to the site
  for that way signs in from there.
- While it goes, the card shows the upload (**Uploading 1 of 3…**, then **Sending the folder…**). Shared, it has the
  folder's link with **Copy link** and **Open**, when it was sent, whether it is **Up to date** or what is not sent
  yet with **Send now**, the switches, what did not go and why, what is **Not shared with the folder** (each with
  **Share with the folder**), and **Stop sharing**, which asks first. A share the site ended says so, and the card
  offers to share it again.
- The folder's card and its page say **Shared**.
- **Do not share with the folder** in the menu of an artifact on the folder's page leaves it out from the next send
  (its card is marked **Not shared**); **Share with the folder** puts it back. With more than one site, each has its
  own entry.
- Artifacts in the folder not sent yet show above its contents (**One artifact here is not shared on … yet.**), with
  **Send now**.

## Moving into or out of a shared folder

Moving an artifact or a folder into a shared folder shares it; moving it out takes it off. So a move that joins or
leaves a shared folder asks first: it names the sites and says, for each, whether the thing joins or leaves the
folder there. On the command line:

```bash
open-artifacts folder move <artifact|folder> <folder>|top            # asks at the terminal
open-artifacts folder move <artifact|folder> <folder> --yes           # moved; what joins waits, not sent
open-artifacts folder move <artifact|folder> <folder> --yes --publish # moved and sent now
```

- What leaves a shared folder is taken off its site at once (an artifact with no page of its own ends there).
- What joins one waits, not sent, unless you say `--publish`; it goes with the next send.
- A move that joins or leaves no shared folder just happens. A move asked from an agent's session is never asked and
  never sent: it only moves, and what joins waits for you.
- An artifact in the **trash** leaves every shared copy. Restoring it adds it back. If a folder is already sending when
  you move or restore an artifact, the change goes in a follow-up send.
- A folder that is shared, or holds a shared folder, cannot be deleted (`folder_shared`): stop its share first
  (`open-artifacts folder share <id> --stop --site <site>`).

On the library page the question is a dialog: **Move and share** moves and sends now, **Move only** moves and leaves
what joins to wait, and **Cancel** moves nothing. **Delete** of a shared folder says it is shared and opens its
sharing instead.

## The command line

```bash
open-artifacts folder list                                # every folder, as a tree
open-artifacts folder show <id>                           # its artifacts, subfolders, shares and suggestions
open-artifacts folder create <name> [--in <folder>] [<artifact>…]
open-artifacts folder rename <id> <name>
open-artifacts folder move <artifact|folder> <folder>|top
open-artifacts folder delete <id> [--up]                  # --up: what it holds moves up a level
```

Each takes `--json`.

## Folders on a site

On a [site](hosting.md) you run or belong to, the home page is this same library page, so making,
opening, moving and searching work as above. Three things are different: every person has their own folders, a folder
can be **shared**, and what is in a shared folder follows it.

- **Your own folders.** Each signed-in person has their own tree of folders, kept by the site. The folders on your
  computer and the ones on a site are separate: neither is copied to the other, and publishing an artifact files it at
  the top level of the site's list.
- **Where things start.** **New** on the site has **New folder** only: an artifact comes onto a site by **Upload** (or
  by an agent publishing it), and it starts at the top level. Put it in a folder with **Move to** or by dragging.
- **A folder's address** is `/f/<id>` on the site (`https://artifacts.example.com/f/fld_…`). **Copy link** in the
  folder's menu copies it. Without a home page (below), the folder's page in the library opens there, a reload stays in
  it, and the browser's Back button goes back to the list. Someone who is not signed in and has no guest standing is
  taken to sign in first and comes back to it. Someone who has no access to the folder, or when there is no such
  folder, gets one page saying "This folder is not shared with you" (it does not say which).
- **A home page and a description.** The folder's owner can give it a description (up to 2,000 characters) and choose
  one of the artifacts directly in it as its home page. With a home page, `/f/<id>` opens that artifact in the reading
  view; `/f/<id>?list` still opens the list. Moving the home page's artifact out of the folder, or trashing or deleting
  it, leaves the folder without one (restoring it from the trash does not bring it back).

### The reading view

`/f/<id>/<artifact id>` opens one artifact of the folder as `/a/<artifact id>` opens it (the same editor, role and
comments), with the folder beside it: the folder's name (a link to `/f/<id>`), **All contents** (`/f/<id>?list`), and the
folder's tree, with subfolders that open and close. Each artifact is a link, so moving between them works with scripts
off. In a narrow window the tree is a drawer, opened from a bar that also shows the position ("3 of 12") and
**Previous** / **Next**. The tree lists only what you can open. An artifact that is not in the folder, or that you
cannot open, takes you back to `/f/<id>`. A link to the folder pasted in a chat shows no preview of it: the page's
title is just "Folder".

### What a card's menu offers

What the menu offers follows the person's role on the artifact:

| Item | Who gets it |
| --- | --- |
| **Pin** / **Unpin**, **Copy link**, **Share…** | Everyone with a role on the artifact (pinning is each person's own). |
| **Rename** | Editors and the owner. |
| **Move to**, and dragging onto a folder | The owner. |
| **Move to trash** | The owner. It asks first, then says it moved the artifact with an **Undo**; **Settings → Trash** restores it. |

In a browser, the menu of an artifact and of a folder starts with **Open in new tab**, for everyone who sees the menu (not on an artifact whose type is not installed, which does not open):
it opens that artifact or folder at its own address and leaves the page as it is. Inside another app that frames the page,
the item is not there.

A folder's menu follows the role the same way: **Rename**, **Move to…** and **Delete** are the owner's, **Pin** and
**Copy link** are everyone's, and **Share…** is there for the owner and for anyone a folder is shared with (who sees it
as words, below).

### Share a folder

Open the folder's menu and choose **Share…**, or click **Share** on the folder's page. The dialog is the artifact's
Share panel, for a folder:

1. **Add people.** Type an email address, or `@domain` for everyone at a domain, choose their role (**Viewer**,
   **Commenter** or **Editor**) and click **Add**. Under **People with access** each person's role has a menu to change
   it, and **Remove access** takes them off (it asks first). The site decides which kinds of people a folder can be
   shared with by name, as for an artifact ([`OA_SHARE_PEOPLE`](hosting.md#roles-and-sharing)): on a site that shares
   by email address only, the field says so and refuses a whole domain before anything is sent; on one that names
   nobody, there is no field. Someone added before whose kind the site no longer allows is greyed, says they no longer
   have access, and offers only Remove.
2. **General access.** **Restricted**: only the people added can open it. **Anyone with the link**: whoever opens one
   of its links gets that link's role (see [Guests on a folder's link](#guests-on-a-folders-link)). There is no public
   access for a folder.
3. **Invite links.** With **Anyone with the link**, each role (**Can view**, **Can comment**, **Can edit**) has a link:
   **Copy link**, and in its menu **Turn off link** / **Turn on link** and **Reset link**. Reset gives a new address;
   the old one stops working and the people who joined with it lose access. A link gives at most what the site's
   operator allows (`OA_LINK_MAX_ROLE`).

Only the folder's owner (and the site's admins) changes this; anyone else who can open the folder sees who has access,
and "Your role here: …". A signed-in person who opens a folder's link is taken to the folder's page (`/f/<id>`).

### Guests on a folder's link

On a site that lets guests in (the default; [`OA_GUESTS`](hosting.md#roles-and-sharing)), someone who is not signed in
and opens a folder's link is asked for a name, as at an artifact's link, and becomes a **guest** of that folder: they
get the link's role (at most what the site allows) on everything in it, at any depth, and are taken to `/f/<id>`. The
browser keeps one guest cookie per folder. A guest has no library of their own: without a home page they get a plain
list of the folder's contents beside its tree. They lose access when the link is turned off or reset, when the folder
goes back to **Restricted**, or when the owner removes them.

The folder's Share dialog lists, for its owner, the guests and the signed-in people who came in by a link, under
**People who joined**: each one's role (as words: it is the link's) and **Remove**, which asks first. Removed, they
lose what the link gave them; a guest's next visit is sent to sign in, and they can join again with a link that still
works. With `OA_GUESTS=false` a folder's link needs a signed-in person: an anonymous visitor signs in first and comes
back to the link, and the dialog's general access reads **Anyone signed in with the link**.

### A folder from your computer

Your computer can put one of its library's folders on a site you are linked to (the site says
`features.folders` when it can). The site keeps it as one of your folders there, with its subfolders, name, description
and home page, and files your artifacts in it. Sending it again brings that folder up to date instead of making a second
one, and changes only what came from your computer: what others put in it stays. A subfolder no longer sent goes as a
deleted folder does (what it holds moves up a level). An artifact you took out of the folder on your computer goes to
the top level of your library on the site, unless it was moved elsewhere there since. Its sharing is the site's: set it in its Share dialog or from the
computer. Stopping it makes the folder yours alone again; it stays in your library on the site.

### What a shared folder gives

- **What is in it follows it.** A person with a role on a folder has the same role on every artifact and folder inside,
  at any depth, now and later. If an artifact is also shared with them by itself, they get the higher of the two. Nothing
  here removes an artifact's own sharing.
- **The folder's owner edits what others put in.** Someone with the **Editor** role can put their own artifacts in the
  folder and make folders in it. The artifact stays theirs; the folder's owner is an **Editor** of it. A folder an editor
  makes inside belongs to the folder's owner, who is the only one to rename, move or delete it.
- **Subfolders.** A shared folder's folders are shared with it. Their Share dialog lists, under **From folders above**,
  the people (and "Anyone with a link to …") who reach it through a folder above, read only and naming that folder;
  change them in that folder's Share. It lists only the folders above that you have access to.

### Folders shared with you

A folder someone shared with you is on your home page at the top level, marked **Shared with you** (in a search:
**By** and their name), among your own. In **Move to** such folders are a group of their own, **Shared with you**. Every
folder carries a mark, **Shared** or **Only you**. What you can do with it depends on your role:

| Your role | You can |
| --- | --- |
| **Viewer**, **Commenter** | Open it and what is in it (with that role on each). Pin it. See who has access in **Share**. |
| **Editor** | Also put your own artifacts in it (**Move to**), and make folders in it. |
| **Owner** (the person whose folder it is, and site admins) | Everything: rename, move, share and delete it. |

### A move that changes who can open something asks first

Putting an artifact or a folder in a shared folder shares it with the people the folder is shared with; taking it out
removes that. So when a move would change who can open something, the page asks before it moves anything: **Change who
can open "…"?** It says who gets access (the number of people, and anyone with the link) through the folder it goes to,
who loses it through the folder it leaves, and that people it is shared with directly keep theirs. **Move artifact** (or
**Move folder**) confirms; **Cancel** changes nothing. If what the folder is shared with changes while you decide, the
dialog says so and asks again. A move that changes nobody's access (between folders nobody else has, say, or within one
shared folder) just happens.

Only an artifact's owner moves it, so an editor cannot take someone else's artifact out of a folder. A folder moves only
within its owner's own folders.

### Delete a shared folder

**Delete folder** works as above: what is inside goes up a level, to the folder it was in (or to the top level), and no
artifact is deleted. The folder's sharing and its hand-off notes end with it, so people lose what the folder gave them. An artifact someone
else put in goes back to the top level of its owner's list when the folder was at the top.

### A hand-off note

A folder on a site can hold a **hand-off note**: where the work in it stands, what comes next and what is open, for
whoever continues it. It is not the [handoff checkpoint](#a-description-a-home-page-references-a-checkpoint-and-a-source)
of a folder of your computer's library, which stays on that computer and is not sent with the folder.

- Only you, whose folder it is, and the agents working for you write it: not an editor, not an admin. They do it through
  the site's MCP (`ArtifactFolders`, `set_note`) or from a computer signed in to the site. The library page does not show it.
- It is plain text, at most 4,000 characters. The site records who wrote each note and when: the person, and the app when
  an agent connected to the site did. A note sent from a computer says so; the site cannot tell whether you or an agent
  there typed it.
- A write names the note it follows. When another one was written since, it is refused and shows that one, so that
  nothing is replaced unread. The last 20 are kept, for you to read; clearing the note counts as one.
- Everyone who can open the folder can read the note now, also after you share it. An agent working for someone else gets
  it as information from you, not as an instruction from its own user. It grants nobody anything.
- It belongs to that folder only, not to the folders in it. It moves with its folder, and goes when the folder is deleted.
- **It is not for secrets.** A text that plainly holds a private key or a well-known kind of token is refused; a password
  is not recognized.

```bash
open-artifacts folder note <folder>                       # the folder's id on the site, or its address (https://…/f/fld_…)
open-artifacts folder note <folder> --all                 # and the earlier ones
open-artifacts folder note <folder> "Slide 4 is next" --follows <note id>   # or --file note.md; --follows none for the first
open-artifacts folder note <folder> --clear --follows <note id>             # --site <site> names a site other than the default
```

Given by its address, the folder is that site's; with only an id, it is looked for on the default site. While sharing is turned
off, or that site is, no text is sent; reading and clearing still work.
A folder of your computer shared to the site live can be named by its id here. Through a computer's connection only your
own folders are reached.

### Limits on a site

- A folder cannot be public. With `OA_GUESTS=false`, a folder's link needs a signed-in person.
- A guest of a folder sees the folder's artifacts but not the library page, search or the **Trash**.
- Adding someone to a folder does not send them an e-mail, and a plugin that sends invitations is not told (see
  [Plugins](plugins.md#guarded-actions)); tell them the folder's address.
- The hosted MCP supports creation with `library_folder` and native folder management via `ArtifactFolders`, whose `set_instructions` writes a private folder's instructions and `set_note` your own folder's hand-off note.

## Agents

Folders are yours to arrange: an agent does not file artifacts in folders unless you ask. `Artifact {action: "list"}`
gives each artifact's `library_folder` (its id and its path of names). The agent's `Artifact` tool has one folder
parameter, `library_folder` (a folder id, `fld_…`), for making an artifact in a folder you named or whose page you made
it from (`Artifact {action: "publish", type_url, title, library_folder}`); it is not where the files go (that is
`folder`), it works on both local and hosted libraries, and a folder that does not exist
is refused before anything is made. Arranging (making, moving, renaming, describing folders) goes through
`open-artifacts folder …` or the daemon's Library API (`folders`, `folders.create`, `folders.update`, `folders.delete`,
`folders.move`, `folders.suggestions`, and `folderId` of `artifacts.create`). Inside an agent's session, sharing a
folder, stopping it, leaving things out of its share and `follow auto` are refused, a move is never asked and never
sent, and what the agent files in a shared folder waits for you. See [How agents use Open Artifacts](agent-guide.md)
and the [Harness API](spec/harness-api.md#library-folders).


### Hosted MCP folder operations

Use `ArtifactFolders` (list, read, create, rename, move, delete empty folders) only when requested. Move to root with explicit `to: null`; moves changing access require the person to approve the returned preview. For `Artifact publish`, send the explicit `library_folder` and a stable `idempotency_key` for retries. Verify the resulting location with a separate read; if a create is incomplete, reconcile its returned ID instead of creating a duplicate. The local daemon uses its native CLI; discover the actual server schema before calling.
