# Working offline, with a site in sync

[中文](offline-sync.zh-CN.md)

Open Artifacts is local-first: every artifact is a folder on your computer, the daemon serves the editors from this
computer, and your agents (Claude Code, Codex, Gemini/Antigravity, any MCP client, the `open-artifacts` command) work
on those folders with no site at all. A site ([Cloudflare](hosting-cloudflare.md), [your own server](hosting-server.md),
[your network](hosting-lan.md)) adds a web address. This page is about keeping the two in step when the site is far away,
switched off, out of its free quota, or simply not there yet.

In short:

- You create, open, edit and delete artifacts on this computer whether or not the site can be reached.
- Each published artifact syncs both ways by itself. What you change here waits on this computer until the site takes it.
- With the **offline copy** on, artifacts made on the site (by a hosted agent or in the browser) come to this computer
  too, and a delete on either side reaches the other side's trash. They also open here, from the library or the
  desktop app, with no sign-in to the site: the copy here is the one you edit, and it syncs.
- Nothing is thrown away to settle a disagreement: when both sides changed the same file, the site's version keeps the
  path and yours is kept next to it under `_agent/conflicts/`.

## Daily use

| You want to… | Do |
| --- | --- |
| See how things stand | Settings → Sharing on the library page: each site's line says when it last synced, how many changes wait to go up, the conflicting copies kept aside, and why syncing stopped. Or `open-artifacts remote status` / `open-artifacts site show <site>`. |
| Sync now | **Sync now** on the site's line, or `open-artifacts remote sync [<site>]`. Syncing also happens by itself; this is for when you do not want to wait. |
| See only what is on one site (say, your offline copy of it) | On the library page, **Sort and filter** → **Sharing** → **On <site>**. The library remembers that site (in the browser's storage) and opens on it next time; **Any** or **Clear filters** shows everything again and forgets it. |
| Keep an offline copy of everything on a site | The site's **…** menu → **Keep an offline copy here**, or `open-artifacts site <site> --mirror on`. Turn it off the same way (`--mirror off`). |
| Work with no connection | Just work. Edits are kept in the artifact's folder; the site's line says **Offline** and they go up when it is back. |
| Get back something you deleted | Deleted here: the library's Trash (its folder is kept on disk). Deleted on the site: the site's Trash; with the offline copy on, putting it back there puts it back here too. |

### What syncs

Every file in an artifact's folder that travels with it: the content, images, attachments, `doc/` and `sheet/` stores.
`_agent/` stays on this computer. Comments and an artifact's database are the site's while it is published (they are
read and written there, and wait while it is away, as [Connecting your computers](connecting-agents.md) says). The
site's own revision history stays on the site. Library folders on the site are not copied; a copied artifact lands in
your Open Artifacts folder.

## What happens when…

**The site cannot be reached.** Each artifact keeps a record of the last version both sides agreed on (its *base*, kept
on disk with the artifact's record). Anything in the folder that differs from it is a change waiting to go up, so the
queue survives a restart of the daemon or of the computer. The daemon tries again on its own, waiting longer each time
(with a random spread, so many computers do not all come back at once), and at once when the site's event stream
connects again. `remote status` lists what is pending per artifact.

**The site's daily free quota is spent.** A Cloudflare site on the free plan has daily limits of D1 row writes and
row reads. When one is reached the site answers `503 quota_exceeded` with `Retry-After` (the seconds until the next
reset, 00:00 UTC), instead of a bare `500`. This computer then:

- stops sending writes to that site until the reset (it does not keep knocking);
- still pulls what changed there, since reading is not refused (when it is the read limit that is spent, it looks again
  at least every 15 minutes);
- keeps your edits queued, and sends them by itself after the reset;
- says so on the site's line and in `remote status` ("has used up its daily free quota").

Nothing you do is lost or needs redoing.

**Both sides changed the same file.** The site's version takes the file's place in the folder, and your version is
saved as `_agent/conflicts/<path>`. The site's line counts these copies; the owning agent session is told in its next
tool result. Compare the two, keep what you want in the file, and delete the copy.

**You delete an artifact here** (with the offline copy on). It goes to the library's Trash here, and to the site's
Trash once the site can be reached, even if this computer restarted in between. The mark that the delete must still go
there is kept with the trashed record. An agent's delete does the same, since it is a delete like yours.

**It is deleted on the site.** With the offline copy on, it goes to the Trash here and its folder stays. If this
computer had changes to it that never reached the site, it is not trashed: it becomes an artifact of this computer
only, with your changes, and the owner is told.

**It is put back from the site's Trash.** With the offline copy on, it is put back here too, in its old folder, not
copied again.

**An artifact is made on the site.** With the offline copy on, it is copied here under the same id within seconds when
this computer is connected (the site's event says so), or at the next pass (every 15 minutes, at connecting, and on
**Sync now**). It is copied once: the site's list is compared with what is here, so a pass never makes a second copy.
An artifact of a type not installed here, or larger than 200 MB, is listed as not copied with the reason.

## Cost on the site

The daemon asks the site about an artifact only when something says it changed (an event, an edit here, Sync now, a
reconnect) and otherwise once an hour, instead of reading each artifact's manifest every 30 seconds. While the site's
event stream is down, nothing says that an artifact changed there, so an artifact with nothing to send is asked every
10 minutes instead, still not every 30 seconds; when the stream is back, every artifact is asked once. A sync that
failed is tried again after its own wait (longer after each failure, or as long as the site says when its quota is
spent), and the 30-second rescan does not cut that wait short. The offline copy reads the site's list of your artifacts once per pass. These keep a free-plan site's D1 and Workers use
low; the [costs](hosting-cloudflare.md#costs) of a site are otherwise as before.

## Settings and commands

| Key | Default | Means |
| --- | --- | --- |
| `sharing.sites.<name>.mirror` | unset (off) | `true`: keep an offline copy of your artifacts on that site, both ways, with deletes going to the other side's trash. Set with `open-artifacts site <name> --mirror on\|off` or Settings → Sharing. The person's to change: an agent's session is refused. |

| Command | Does |
| --- | --- |
| `open-artifacts remote sync [<name>] [--json]` | Sync now: each site's offline copy, then every published artifact; waits, then prints `remote status`. |
| `open-artifacts site <name> --mirror on\|off` | The offline copy of that site. |
| `open-artifacts remote status [--json]` | Per site: reachable, the quota pause, the offline copy (copies, deletes waiting, artifacts not copied), and per artifact what is pending and the conflicting copies. |

Environment variables, for tests and unusual set-ups: `OPEN_ARTIFACTS_LINK_HOST_CHECK_MS` (how often an artifact
nobody changed is checked on the site, default 3600000), `OPEN_ARTIFACTS_LINK_STREAM_DOWN_CHECK_MS` (the same while
the site's event stream is down, default 600000), `OPEN_ARTIFACTS_LINK_MIRROR_MS` (the offline copy's pass,
default 3600000), `OPEN_ARTIFACTS_MIRROR_MAX_BYTES` (the largest artifact copied, default 209715200).

## Install and update

Nothing new to install: the offline copy and the quota handling are part of the daemon (`open-artifacts`) and of the
site. Update the daemon as usual (Desktop updates itself; `npm install -g @openartifactsai/cli` or your agent app's plugin
update otherwise), then restart it (`open-artifacts daemon restart`). A site answers the quota with `503` only once it runs this
version; an older site still answers `500`, which the daemon treats as the site being away (edits wait and are retried),
just with more retries.

## Recovery

- **A sync stays stuck.** `open-artifacts remote status` names the artifact and the reason. Fix what it says (sign in
  again with `open-artifacts remote add <name> <host>` when it says unauthorized), then `open-artifacts remote sync`.
- **You want the site's version of an artifact as it is.** Move your copy's files aside, then `open-artifacts remote
  sync`: the site's files come back into the folder.
- **You want an artifact here and not on the site any more.** `open-artifacts unpublish <id>`: it brings the site's
  latest home first, then it is this computer's only (the site keeps it in its Trash).
- **The daemon or the computer stopped in the middle of a sync.** Nothing to do: the base on disk and the folder say what
  still differs, and the next sync carries on from there. A delete waiting for the site is still marked in the Trash.
- **A deleted artifact came back, or one did not go.** Deletes only go to trashes, on both sides, so restore it from the
  Trash where you need it.
