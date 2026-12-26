#!/usr/bin/env node
/**
 * `open-artifacts`: the Open Artifacts command line.
 *
 *   open-artifacts daemon run [--port <n>] | ensure | status | stop | restart
 *   open-artifacts mcp [--harness <name>] [--session-env <VAR>] [--channel] [--events] [--no-workspace]   stdio MCP server, bridged to the daemon (--session-env: the variable holding the session id; --channel: push comment notices, claude/channel; --events: MCP 2026-07-28 and its Events extension, feedback as artifact.feedback events; --no-workspace: its folder is no workspace, the session's is)
 *   open-artifacts types [list] [--workspace <dir>]
 *   open-artifacts types new <id> [--scope user|project] [--template page|data] [--name <name>] | check <id|dir> [--for-share]
 *   open-artifacts types from <page artifact | saved page folder|.html> --id <id> [--scope user|project] | enable|disable <id> | trust|untrust [<dir>]
 *   open-artifacts artifact '<json args>'                 the Artifact tool; also: open-artifacts data '<json>', open-artifacts comments '<json>'
 *                                                       the JSON from a file (--file <path>) or stdin (-) instead, where the shell drops its quotes
 *   open-artifacts open <url|id>                          print the view url (and ask the owner's harness to show it)
 *   open-artifacts wait [--timeout <ms>]                  wait for this session's next messages (OPEN_ARTIFACTS_SESSION / --session)
 *   open-artifacts hook <event> [--harness <name>]        harness hooks: SessionStart, UserPromptSubmit, Stop
 *   open-artifacts watch [--harness <name>]               print a line whenever comments wait for this session (a harness monitor)
 *   open-artifacts chatgpt [--port <n>] [--workspace <dir>] [--rotate]   the tools over HTTP for ChatGPT on the web (behind an HTTPS tunnel)
 *   open-artifacts home                                   print the Open Artifacts home folder
 *   open-artifacts config [list] | get <key> | set <key> <value> | unset <key>   [--project | --local] [--workspace <dir>]   settings (config.ts)
 *   open-artifacts skill render [--command X] [--harness H] [--form entry|full] | install --command X --dir D [...]   the skill for a harness
 *   open-artifacts harness add <profile.json> | list [--json] | remove <name>   harness profiles of your own
 *   open-artifacts harness --stdio --harness <name>       the Harness API as JSON-RPC lines on stdin/stdout (stdio-bridge.ts)
 *   open-artifacts runtime status [--json] [--check] | update [--version <v>] | pin <range>|--clear | policy [<word>]   the runtime (cli-runtime.ts)
 *   open-artifacts doctor [--harness <name> [--session <id>]] [--workspace <dir>] [--json]   check the setup (doctor.ts); with --session, the host's conformance steps (doctor-conformance.ts)
 *   open-artifacts remote add <name> <https://host> [--insecure-http] [--no-browser] | list | remove <name> [--force] [--json] | status [--json]    cloud remotes
 *   open-artifacts remote default <name> | --clear       the remote used when none is named
 *   open-artifacts remote auto on|off                     publish new artifacts to the default remote by themselves
 *   open-artifacts remote sync [<name>]   sync now: each site's offline copy, then every published artifact
 *   open-artifacts publish <id|folder> [--remote <name>]  publish an artifact (a folder not added yet is added first); unpublish <id> takes it off
 *   open-artifacts site list | status | add <url> | remove | default | login | logout | enable | disable   the sites (cli-share.ts)
 *   open-artifacts share <id> --site <site> [...] | --update | --status | --stop [--site <site>]   shares on any site (cli-share.ts)
 *   open-artifacts folder list | show | create | rename | describe | home | follow | note | move | delete | share   library folders (cli-folders.ts)
 *   open-artifacts trash empty [--site <site>] [--dry-run | --confirm] [--json]   Empty trash on a site (cli-trash.ts)
 *   open-artifacts history <page folder> [--all] [--json] | show <n> <path> | restore <n> [path…]   a page's versions (cli-history.ts)
 *   open-artifacts --version | -v                         print this runtime's version (as the single-file executable does)
 */

// First: the variables' names from before 0.23 count, before any module below reads one.
import './legacy-env.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve as resolvePath, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { endProcess } from '@openartifactsai/server-sdk/child';
import { LIBRARY_ROUTES, MCP_PROTOCOL_VERSIONS, currentArtifactsUrl, modernRequestHeaders, readSse, requestEra, withLegacyHeaderNames, type McpMessage, type ConfigScope, type ConfigSetRequest, type ConfigSetResponse, type DaemonState, type SessionRef, type ToolCallResult, type TypesFromResponse, type TypesNewResponse, type TypePackagePreview, type TypesSettingResponse, type TypesPublishResponse, type TypesUnpublishResponse } from '@openartifactsai/protocol';
import { agentSessionOf, dataChoice, dataLeftOut, DATA_QUESTION, personOnlyRefusal, saidYes, type PersonAct, type PluginAct } from '../agent-session.ts';
import { api, ensureDaemon, readDaemon, restartDaemon } from '../client.ts';
import { harnessProfile, shippedProfilesDir } from '../harness.ts';
import { addUserProfile, listProfiles, removeProfile } from '../harness-profiles.ts';
import { hookDialectOf } from '../hook-dialects.ts';
import { extractHookReply } from '../hook-reply.ts';
import { clientShowsApps } from '../mcp-app.ts';
import { mayResend, neverSent, unknownResult } from '../mcp-resend.ts';
import { relaySamplingStream, samplingOf } from '../models/mcp-sampling.ts';
import { files, openArtifactsHome } from '../paths.ts';
import { remoteRemovedText, remoteStatusText } from '../remote-status.ts';
import type { CloudStatus, RemoteStatus } from '../link.ts';
import { CONFIG_KEYS, configList } from '../config.ts';
import { orcaPaneKey } from '../orca-cli.ts';
import { loadSettings } from '../settings.ts';
import { TypeRegistry } from '../types.ts';
import { checkType, typeDirOf } from '../type-authoring.ts';
import { isAddress, loadTypePackage, packType, previewText, typeSourceOf } from '../type-packages.ts';
import { skillCommand } from '../cli-skill.ts';
import { runtimeCommand } from '../cli-runtime.ts';
import { agentsCommand } from '../agent-apps/cli.ts';
import { accountCommand, shareCommand, siteCommand, type ShareCommandIo } from '../cli-share.ts';
import { folderCommand } from '../cli-folders.ts';
import { trashCommand } from '../cli-trash.ts';
import { historyCommand } from '../cli-history.ts';
import { doctorText, runDoctor } from '../doctor.ts';
import { DOCTOR_CHECKS } from '../doctor-checks.ts';
import { runStdioBridge } from '../stdio-bridge.ts';
import { exitWithHolders } from '../lifeline.ts';
import pkg from '../../package.json' with { type: 'json' };

const argv = process.argv.slice(2);

const USAGE = `open-artifacts daemon run [--port <n>] | ensure | status | stop | restart
open-artifacts mcp [--harness <name>] [--session-env <VAR>] [--channel] [--events] [--no-workspace]   stdio MCP server, bridged to the daemon
                                                     (--session-env: the variable that holds the session id; --channel: push comment notices, claude/channel;
                                                     --events: MCP 2026-07-28 and its Events extension, feedback as artifact.feedback events;
                                                     --no-workspace: the folder it runs in is no workspace; calls go to the session the app's
                                                     hooks registered, in that session's folder: for an app that starts one server for all its
                                                     sessions in the home folder, such as MiniMax Code)
open-artifacts types [list] [--workspace <dir>]   the types here (JSON): scope, source (builtin | local | installed), version, uid…
open-artifacts types new <id> [--scope user|project] [--template page|data] [--name <name>]
                                                     make a starter type (default: in the user root, the page template)
open-artifacts types check <id|folder> [--for-share]  what is wrong with a type (JSON); exits 1 when there are errors
open-artifacts types from <page artifact | saved page> --id <id> [--scope user|project] [--name <name>]
                                                     make a type from a page artifact, or from a page saved
                                                     from claude.ai (a folder with index.html, or an .html file)
open-artifacts types enable <id> | disable <id>       turn a type on or off (settings.json disabledTypes)
open-artifacts types trust [<dir>] | untrust [<dir>]  trust a project folder's types (default: this folder) or stop
open-artifacts types pack <id|folder> [--out <file|dir>]   check a type for sharing and write <id>-<version>.oatype
                                                     (prints its path, sha256 and size)
open-artifacts types install <file.oatype|https://…> [--as <id>] [--yes]   show what the package is (name, version,
                                                     source, capabilities, network, its SKILL.md), ask, then install it
open-artifacts types update <id> [--yes] | uninstall <id>   fetch an installed type again from its source, or remove it
open-artifacts types publish <id> [--remote <site>] [--visibility private|site|link] | unpublish <id> [--remote <site>]
                                                     list a type of yours in a site's catalog, or take it off
open-artifacts import <artifact.zip | link> [--folder <dir>]   an artifact's archive (its Download zip) as an
                                                     artifact here, its type (the same uid) here too; or a Motion
                                                     film's source ZIP (Motion's Export, or claude.ai's) as a
                                                     motion artifact; or a copy of an artifact shared to the web,
                                                     from its copy link (https://…/a/<id>/copy) or its page link;
                                                     or a design canvas, a slide deck, a design system or a page
                                                     shared on claude.ai (https://claude.ai/artifact/<id>)
open-artifacts artifact '<json args>'                 the Artifact tool; also: open-artifacts data '<json>', open-artifacts comments '<json>'
                                                     the JSON from a file (--file <path>) or stdin (-) instead, where the
                                                     shell drops its quotes (Windows PowerShell, cmd)
open-artifacts open <url|id>                          print the view url (and ask the owner's harness to show it)
open-artifacts wait [--timeout <ms>]                  wait for this session's next messages (OPEN_ARTIFACTS_SESSION / --session)
open-artifacts hook <event> [--harness <name>]        harness hooks: SessionStart, UserPromptSubmit, Stop
open-artifacts watch [--harness <name>]               print a line whenever comments wait for this session (a harness monitor)
open-artifacts chatgpt [--port <n>] [--workspace <dir>] [--rotate]   the tools over HTTP for ChatGPT on the web (behind an HTTPS tunnel)
open-artifacts home                                   print the Open Artifacts home folder
open-artifacts config [list] [--workspace <dir>] [--harness <name>]   the settings in effect here (JSON): each value, who
                                                     set it (you for this project, the project, you, the app, nobody),
                                                     and what of the project's settings file is not used
open-artifacts config get <key> [--workspace <dir>]   one value in effect
open-artifacts config set <key> <value> [--project | --local]   set artifactsLocation (home | workspace), artifactsDir,
                                                     homeWorkspace, serverPort, share.endpoint (the share service's
                                                     https address), share.enabled (true | false: sharing to the web
                                                     at all), orca.wakeIdleAgents (auto | on | off: type a line to wake
                                                     an idle agent in an Orca terminal) or orca.wakeLine (that line)
                                                     in your settings.json; --project: in
                                                     this project's .agents/open-artifacts/settings.json (for everyone
                                                     who uses the repository); --local: for you, in this project only
open-artifacts config unset <key> [--project | --local]   remove it there, so the next source decides
open-artifacts skill render [--command <name>] [--harness <name>] [--form entry|full] [--workspace <dir>] [--json]
                                                     the /open-artifacts skill as that harness gets it (its command, rules…)
open-artifacts skill install --command <name> --dir <skills folder> [--harness <name>] [--form entry|full] [--force]
                                                     write <dir>/<name>/SKILL.md, only when it changed
open-artifacts harness add <profile.json>             add your own profile of a harness (it wins over the shipped one
                                                     and over what the harness's adapter reports)
open-artifacts harness list [--json]                  the harness profiles in effect, and where each comes from
open-artifacts harness remove <name>                  remove a profile from <home>/harnesses (a shipped one stays)
open-artifacts harness --stdio --harness <name>       the Harness API for a host, as JSON-RPC 2.0 lines on stdin/stdout
                                                     (starts the daemon, says hello, reconnects; logs on stderr)
open-artifacts runtime status [--json] [--check]      the runtimes here, which one starts, updates (--check asks now)
open-artifacts runtime update [--version <x.y.z>]     install the newest compatible runtime from npm (checked by sha512)
open-artifacts runtime pin <range> | --clear          keep the runtime within a version range, e.g. ^0.14
open-artifacts runtime policy [auto|prompt|bundled|default]   the update policy in effect and where it comes from; a word
                                                     sets yours (default removes it)
open-artifacts agents list [--json]                  the agent apps here and their Open Artifacts plugin: found or not,
                                                     its state (absent, current, outdated, newer, legacy, broken, dev),
                                                     what can be done; the copies of the skill; node
open-artifacts agents install | update | uninstall | migrate | repair | remove-legacy <app> [--replace] [--restart-daemon] [--approve <fingerprint>] [--json]
                                                     change an app's plugin with its own command line (or by copying its
                                                     folder; doubao: uploaded with Doubao's dbx, install also updates);
                                                     --replace: one from elsewhere is replaced; --restart-daemon: the
                                                     daemon runs from a folder this changes; --approve: what the app
                                                     asked you to approve (Orca prints the fingerprint)
open-artifacts agents prepare <app> [--restart-daemon] [--json]
                                                     make the plugin folder that hermes, devin or zcode is given to
                                                     install by hand, or the ZIP doubao is given to upload (see agents
                                                     guide <app>)
open-artifacts agents update --all [--restart-daemon] [--json]   update every outdated plugin
open-artifacts agents guide <app> [--json]            the steps to do it by hand (for zcode, the only way; for doubao,
                                                     also a prompt for Doubao Work's agent)
open-artifacts agents skill list [--json]             the copies of the skill, the folders it can go to, an MCP server entry
open-artifacts agents skill install (--global [--dir <dir>] | --project <dir> [--subdir <dir>] [--link <dir>]... [--light]) [--json]
                                                     a whole copy, global or in a project; --light: in a project only a
                                                     SKILL.md that runs the global copy; --link: another skills folder
                                                     of the project links to that copy
open-artifacts agents skill update | remove <path> [--json]
open-artifacts doctor [--harness <name>] [--workspace <dir>] [--json]   check this computer's setup, and where a session
                                                     of that app in this folder keeps new artifacts; exits non-zero
                                                     when a check fails
open-artifacts doctor --harness <name> --session <id> [--json]   also run the host's conformance steps as that session
                                                     (makes and removes a test artifact, asks the session once)
open-artifacts remote add <name> <https://host> [--insecure-http] [--no-browser]   link this computer to a cloud host (signs
                                                     in in the browser; --no-browser prints the address and code instead;
                                                     http only on a private network, unless --insecure-http)
open-artifacts remote list | status [--json] | remove <name> [--force] [--json]
open-artifacts remote default <name> | --clear        the remote publish uses when none is named (the first one added)
open-artifacts remote auto on|off                     publish every new artifact to the default remote by itself
open-artifacts remote sync [<name>] [--json]          sync now: each site's offline copy, then every published artifact
open-artifacts publish <id|folder> [--remote <name>] [--with-type]   publish an artifact to a cloud remote (its folder
                                                     keeps syncing; a folder not added yet is added first; --with-type
                                                     publishes its type to the site first)
open-artifacts unpublish <id>                         take it off the host; it is local only again
open-artifacts account login [--endpoint <url>] [--no-browser] | logout | status [--json]   sign this computer in to the
                                                     share service (approve in the browser), sign it out, or see who
open-artifacts share <id|url> [--yes] [--no-copy] [--auto on|off]   share an artifact to the web, read-only, for anyone
                                                     with the link (says what goes and what is left out, then asks)
open-artifacts share <id|url> --update | --stop | --refresh | --status | --auto on|off | --copy | --no-copy
                                                     a new revision now (only what changed is sent), stop sharing (the
                                                     link stops working), read it again, show it, update by itself 30 s
                                                     after you stop changing it, let viewers copy it or not
open-artifacts share list [--all] [--json]            your shares at the share service
open-artifacts site list [--fresh] [--json] | status [<site>] [--json]   the sites artifacts are shared to: this network,
                                                     the official site and the ones you added, what each offers
open-artifacts site add <url> [--name <name>] [--no-browser] [--insecure-http]   add a site and sign in to it (live first
                                                     when it offers both)
open-artifacts site remove <site> [--force] | default <site>|--clear | enable <site> | disable <site> [--stop-shares]
open-artifacts site login <site> [--sync snapshot|live] [--no-browser] | logout <site>
open-artifacts share <id|url> --site <site> [--sync snapshot|live] [--access link|restricted|public]
                     [--role viewer|commenter|editor] [--no-copy] [--with-type] [--data] [--yes]   share it on a site
open-artifacts share <id|url> --update | --status | --stop [--site <site>]   on a site; share list --site <site>
open-artifacts share <id|url> --stop --keep-in-folders | --own-link on|off [--site <site>]   in a shared library folder:
                                                     only its own link stops, or it gets one again
open-artifacts folder list | show <id> | create <name> [--in <folder>] [--description <text>] [--project [<dir>]]
                     [--session <id> --harness <app>] [--follow off|suggest|auto] [<artifact>…]   library folders
open-artifacts folder rename <id> <name> | describe <id> <text> | home <id> <artifact>|none | follow <id> off|suggest|auto
open-artifacts folder ref <id> <artifact> [--role <role>] [--at <n>] | unref <id> <artifact>…   artifacts it points to
open-artifacts folder checkpoint <id> --next <text> [--decision <text>]… [--question <text>]… [--source <artifact>]… | --clear
open-artifacts folder handoff <id>   the checkpoint as a summary for whoever picks the work up next
open-artifacts folder note <folder> [--all] [--site <site>]   the hand-off note of a folder on a site (its id or address
                                                     there), with who wrote it; the checkpoint above stays on this computer
open-artifacts folder note <folder> <text>|--file <path>|--clear --follows <note id>|none [--site <site>]   write it over
                                                     the one you read; refused, showing it, when another is there by now
open-artifacts folder move <folder|artifact> <folder>|top [--yes] [--publish] | delete <id> [--up]
open-artifacts folder suggestions <id> | dismiss <id> <artifact>…   its source's artifacts suggested for it
open-artifacts folder share <id> [--site <site>] [--sync snapshot|live] [--update] [--auto on|off] [--yes]
                     | --status | --stop | --exclude|--include <item>… [--site <site>]   share a folder on a site: one link
open-artifacts trash empty [--site <site>] [--dry-run | --confirm] [--json]   Empty trash on a site: --dry-run lists what
                                                     would go; --confirm deletes exactly that for good (cannot be undone)
open-artifacts history <page folder> [--all] [--json]   a page's versions, newest first (each publish keeps one)
open-artifacts history <page folder> show <n> <path> | restore <n> [path…]   a file as version n left it; bring it back
                                                     (a version of its own; the page's data under db/ stays as it is)
open-artifacts --version | -v                         print this runtime's version
publish, unpublish and remote add / remove / default / auto are the person's decisions: run inside an agent's session,
they are refused, and the agent asks the person instead (so are harness add / remove, runtime update / pin / policy,
types enable / disable / trust / untrust / install / update / uninstall, agents, except list, guide and skill list,
account login, site add / remove / default / login / logout / enable / disable, share, except --status, --refresh and
share list, folder share, except --status, folder follow auto, and trash empty, except --dry-run). Inside an agent's session, what is filed in a
shared folder waits there, not sent, for the person.`;

/** Takes `--name <value>` out of the arguments. */
function flag(name: string): string | undefined;
function flag(name: string, fallback: string): string;
function flag(name: string, fallback?: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const value = argv[i + 1];
  argv.splice(i, 2);
  return value ?? fallback;
}

const out = (value: unknown): void => void process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`);

/** What `die` throws once it has said why the command cannot go on: it unwinds to `main`, which ends with `code`. */
class CommandEnded extends Error {
  readonly code: number;
  constructor(code: number) {
    super('the command ended');
    this.code = code;
  }
}

function die(message: string, code = 1): never {
  process.stderr.write(`open-artifacts: ${message}\n`);
  throw new CommandEnded(code);
}

/** The session id from the harness profile's own environment variable, if it names one. */
function sessionFromEnv(harness: string): string | undefined {
  // `--session-env <VAR>`: the variable that holds the session id here, for an app whose variable is in every one of
  // its terminals (Orca's ORCA_PANE_KEY), so it cannot be a profile's `sessionEnv`: that would mark the person's own
  // commands as an agent's.
  const named = flag('session-env');
  const variable = named && /^[A-Z_][A-Z0-9_]*$/.test(named) ? named : harnessProfile(harness).sessionEnv;
  return process.env.OPEN_ARTIFACTS_SESSION ?? (variable ? process.env[variable] : undefined);
}

/**
 * Who this command runs for: `--session`, `OPEN_ARTIFACTS_SESSION`, or the harness's own variable; its workspace is
 * `--workspace`, else this process's folder unless that is a plugin's own ({@link ownWorkspace}).
 */
function caller(): SessionRef {
  const harness = flag('harness') ?? process.env.OPEN_ARTIFACTS_HARNESS ?? 'cli';
  const session = flag('session') ?? sessionFromEnv(harness) ?? null;
  return { harness, session, workspace: flag('workspace') ?? ownWorkspace() };
}

/**
 * This process's folder as the caller's workspace, unless it is a plugin's own folder: agent apps (Codex, Antigravity)
 * start a plugin's MCP server and hooks there, an agent may run the command line from a skill's folder (Doubao Work's
 * plugin is only a skill), and what is made must not land in the plugin. The skill's launcher names its plugin
 * (`OPEN_ARTIFACTS_PLUGIN_DIR`; Doubao's launcher, its skill folder; MiniMax's, the plugin's root); the apps name theirs
 * too.
 */
function ownWorkspace(): string | null {
  const real = (dir: string): string => {
    try {
      return realpathSync(dir);
    } catch {
      return resolvePath(dir);
    }
  };
  const cwd = real(process.cwd());
  const env = process.env;
  const plugins = [env.OPEN_ARTIFACTS_PLUGIN_DIR, env.PLUGIN_ROOT, env.CLAUDE_PLUGIN_ROOT, env.CODEBUDDY_PLUGIN_ROOT, env.CURSOR_PLUGIN_ROOT, env.DEVIN_PLUGIN_ROOT, env.GROK_PLUGIN_ROOT, env.KIMI_PLUGIN_ROOT, env.MINIMAX_PLUGIN_ROOT].filter((dir): dir is string => !!dir);
  return plugins.some((dir) => {
    const root = real(dir);
    return cwd === root || cwd.startsWith(root + sep);
  })
    ? null
    : process.cwd();
}

/** This process's ancestors' pids (a hook's parent may be a shell the harness started). */
function ancestors(start = process.ppid, depth = 4): number[] {
  const pids: number[] = [];
  let pid = start;
  for (let i = 0; i < depth && pid > 1; i++) {
    pids.push(pid);
    try {
      pid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim());
    } catch {
      break;
    }
  }
  return pids;
}

/**
 * A tool call's JSON: the argument itself (`'{…}'`), or, for a shell that drops the double quotes inside an argument
 * (Windows PowerShell 5.1, cmd), a file's text (`--file <path>`) or stdin's (`-`). A UTF-8 byte order mark at the start
 * (what Windows PowerShell's `Set-Content -Encoding UTF8` writes) is left out.
 */
function toolJson(command: string, sub: string | undefined): string | undefined {
  const text = (what: string, read: () => string): string => {
    try {
      const value = read();
      return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
    } catch (error) {
      die(`${command}: cannot read ${what} (${(error as Error).message})`);
    }
  };
  const file = sub === '--file' ? argv.shift() : undefined;
  if (sub === '--file' && (!file || file.startsWith('--'))) die(`${command} --file <path of a JSON file>`);
  // The only arguments after the JSON (or its file) are the caller's scope flags. Refuse ambiguous or malformed
  // scope before reading stdin/a file, resolving the caller, or starting the daemon. A typo must not silently dispatch.
  const callerFlags = new Set(['--harness', '--session', '--session-env', '--workspace']);
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const value = argv[i + 1];
    if (!callerFlags.has(name) || seen.has(name) || !value || value.startsWith('--') || (name === '--session-env' && !/^[A-Z_][A-Z0-9_]*$/.test(value))) {
      die(`${command}: unexpected, duplicate or incomplete caller arguments; use --harness, --session, --session-env or --workspace with a value`);
    }
    seen.add(name);
  }
  if (sub === '-') return text('stdin', () => readFileSync(0, 'utf8'));
  if (file !== undefined) return text(file, () => readFileSync(resolvePath(file), 'utf8'));
  return sub;
}

async function tool(name: string, json: string | undefined): Promise<void> {
  let args: Record<string, unknown>;
  try {
    args = json === undefined ? {} : (JSON.parse(json) as Record<string, unknown>);
  } catch {
    // `{action:list,scope:types}`: what Windows PowerShell 5.1 and cmd pass on of '{"action":"list","scope":"types"}'.
    if (json && /^\s*[{[]/.test(json) && !json.includes('"')) {
      die(`${name}: the shell dropped the double quotes of the JSON (Windows PowerShell and cmd do): write it to a UTF-8 file and pass --file <path>, or pipe it in with -`);
    }
    die(`${name}: the argument is JSON, like '{"action": "list", "scope": "types"}' (or --file <path>, or - for stdin)`);
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) die(`${name}: the argument is a JSON object, like '{"action": "list", "scope": "types"}'`);
  const who = caller();
  const state = await ensureDaemon();
  const result = await api<ToolCallResult>(state, 'tools.call', { name, arguments: args, caller: who });
  out(result);
  if (result?.error) process.exitCode = 1;
}

/** The note a channel-mode bridge adds to the MCP `instructions`. */
const CHANNEL_NOTE =
  'Messages that arrive as <channel source="open-artifacts" …> say that the person sent comments or requests from an artifact\'s page. Call ArtifactComments {action: "read", url} with the url they name: its result carries the messages. Then handle them as any "[Artifact comment sent to agent]" message.';

/**
 * Channel mode (`open-artifacts mcp --channel`, for harnesses whose MCP client takes server-pushed messages, such as
 * Claude Code's `claude/channel`): watches the daemon's events and, when a comment or request for this session lands
 * in its inbox, pushes a short notice telling the agent to read it. The notice carries no comment text and takes
 * nothing from the inbox, so where the harness drops it (channels off) the messages still reach the agent through
 * its hooks or its next Open Artifacts call.
 */
function watchWakes(options: {
  harness: string;
  session: string | undefined;
  daemon: () => Promise<DaemonState>;
  notify: (artifact: { url: string; title: string }) => void;
  depth?: number;
  /** The caller's workspace (default: this process's folder, {@link ownWorkspace}); `null` for none. */
  workspace?: string | null;
}): void {
  const pids = ancestors(process.ppid, options.depth ?? 2);
  const workspace = options.workspace !== undefined ? options.workspace : ownWorkspace();
  let mine: SessionRef | null = options.session ? { harness: options.harness, session: options.session, workspace } : null;
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const resolveMine = async (state: DaemonState): Promise<SessionRef | null> => {
    if (mine) return mine;
    const body = await api<{ session?: SessionRef | null }>(state, 'session.resolve', { pids, harness: options.harness, workspace }).catch(() => ({
      session: null,
    }));
    if (body.session?.session) mine = body.session;
    return mine;
  };
  const notice = async (state: DaemonState, id: string): Promise<void> => {
    const [me, artifact] = await Promise.all([
      resolveMine(state),
      api<{ url?: string; title?: string; owner?: { harness?: string; session?: string | null } | null }>(state, 'artifact', undefined, { query: { id } }).catch(() => null),
    ]);
    if (!me?.session || !artifact?.url || artifact.owner?.harness !== me.harness || artifact.owner?.session !== me.session) return;
    options.notify({ url: artifact.url, title: String(artifact.title ?? 'an artifact').replace(/\s+/g, ' ').slice(0, 120) });
  };
  const connect = async (): Promise<void> => {
    for (;;) {
      try {
        const state = await options.daemon();
        await resolveMine(state);
        const response = await fetch(new URL('/api/open-artifacts.events', state.url), { headers: { Authorization: `Bearer ${state.token}` } });
        if (!response.ok || !response.body) throw new Error(`events: ${response.status}`);
        for await (const message of readSse(response.body)) {
          const data = message.data
            .split('\n')
            .map((line) => line.trim())
            .join('\n');
          if (!data) continue;
          let event: { type?: string; artifactId?: string; via?: string };
          try {
            event = JSON.parse(data) as typeof event;
          } catch {
            continue;
          }
          // Only what waits in an inbox: a live delivery or a wait that took it needs no notice.
          if (event.type !== 'wake/state' || event.via !== 'inbox' || !event.artifactId) continue;
          const id = event.artifactId;
          // Several comments sent at once make one notice.
          clearTimeout(pending.get(id));
          pending.set(
            id,
            setTimeout(() => {
              pending.delete(id);
              void notice(state, id);
            }, 1500),
          );
        }
      } catch {
        // The daemon went away or restarted: try again shortly.
      }
      await new Promise((done) => setTimeout(done, 3000));
    }
  };
  void connect();
}

/** The one-line notice of comments waiting for the agent (it carries no comment text, so it cannot be forged from a page). */
function wakeNotice(url: string, title: string): string {
  return `The person sent comments or requests from the artifact "${title}". Call ArtifactComments {action: "read", url: "${url}"} to receive them, then handle them.`;
}

/**
 * `open-artifacts watch [--harness <name>]`: prints one line per comment notice for this session, for as long as it
 * runs (a harness's background monitor, such as a Claude Code plugin monitor, turns each line into a notification).
 * The session is OPEN_ARTIFACTS_SESSION / the profile's variable, else the one a hook registered for an ancestor
 * process. It waits for a daemon rather than starting one. It ends once the app that started it is gone (its parent,
 * and past any shells the first process that is not one; see lifeline.ts), or when its output can no longer be written:
 * an app that quits does not always stop its monitor (on Windows a child outlives its parent).
 */
async function watch(): Promise<void> {
  process.stdout.on('error', () => process.exit(0));
  exitWithHolders();
  const harness = flag('harness', process.env.OPEN_ARTIFACTS_HARNESS ?? 'mcp');
  const session = sessionFromEnv(harness);
  const daemon = async (): Promise<DaemonState> => {
    for (;;) {
      const state = await readDaemon();
      if (state) return state;
      await new Promise((done) => setTimeout(done, 5000));
    }
  };
  watchWakes({ harness, session, daemon, depth: 4, notify: ({ url, title }) => out(`Open Artifacts: ${wakeNotice(url, title)}`) });
}

/**
 * `open-artifacts mcp`: one stdio MCP client, bridged to the daemon's `/mcp` (each line one POST).
 *
 * `--events` (or `OPEN_ARTIFACTS_EVENTS=1`) also bridges MCP revision 2026-07-28 and its Events extension: the client's
 * `server/discover` probe is answered (without it, the bridge answers it and `events/*` with method not found, so a
 * client that speaks both revisions keeps to `initialize`); an `events/stream` is relayed as notifications on stdout,
 * until the client cancels it (`notifications/cancelled`) or closes stdin; a stream the daemon ends (it restarted or
 * went idle) is opened again, once a daemon runs, with the last cursor seen and the same request id.
 *
 * `--no-workspace` (or `OPEN_ARTIFACTS_NO_WORKSPACE=1`): the bridge names no workspace, so each call goes to the session
 * its app's hooks registered (by process ancestry, else the one of this harness seen last) and to that session's
 * folder. For an app that starts one bridge for all its sessions in a folder that is none of theirs (MiniMax Code: the
 * home folder): named as the workspace, that folder would match no session, and artifacts would land in it.
 */
async function mcpBridge(): Promise<void> {
  const harness = flag('harness', process.env.OPEN_ARTIFACTS_HARNESS ?? 'mcp');
  const channel = argv.includes('--channel') || process.env.OPEN_ARTIFACTS_CHANNEL === '1';
  if (argv.includes('--channel')) argv.splice(argv.indexOf('--channel'), 1);
  const events = argv.includes('--events') || process.env.OPEN_ARTIFACTS_EVENTS === '1';
  if (argv.includes('--events')) argv.splice(argv.indexOf('--events'), 1);
  const noWorkspace = argv.includes('--no-workspace') || process.env.OPEN_ARTIFACTS_NO_WORKSPACE === '1';
  if (argv.includes('--no-workspace')) argv.splice(argv.indexOf('--no-workspace'), 1);
  const session = sessionFromEnv(harness);
  const workspace = noWorkspace ? null : ownWorkspace();
  const ppids = ancestors(process.ppid, 4).join(',');
  let state: DaemonState = await ensureDaemon();
  // The client shows MCP Apps (it said so in initialize): the daemon then offers ShowArtifact and its view.
  let apps = false;
  // A client that declared `sampling`: its own session with the daemon, and the stream the daemon's requests come down.
  let samplingSession: string | null = null;
  let initialize: string | null = null;
  const headers = (): Record<string, string> => ({
    ...(samplingSession ? { 'Mcp-Session-Id': samplingSession } : {}),
    'Content-Type': 'application/json',
    Authorization: `Bearer ${state.token}`,
    'X-Open-Artifacts-Harness': harness,
    ...(workspace ? { 'X-Open-Artifacts-Workspace': encodeURIComponent(workspace) } : {}),
    'X-Open-Artifacts-PPID': ppids,
    ...(session ? { 'X-Open-Artifacts-Session': session } : {}),
    ...(apps ? { 'X-Open-Artifacts-UI': '1' } : {}),
  });
  const write = (line: string): void => void process.stdout.write(`${line}\n`);
  let watching = false;
  /** The open event streams, by request id: aborted by the client's `notifications/cancelled`. */
  const streams = new Map<string, AbortController>();
  const send = async (line: string): Promise<void> => {
    let message: { id?: unknown; method?: string; params?: { capabilities?: unknown; requestId?: unknown } };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    if (message.method === 'initialize') {
      apps = clientShowsApps(message.params?.capabilities);
      if (samplingOf(message.params?.capabilities).sampling) initialize = JSON.stringify(message);
    }
    if (message.method === 'notifications/cancelled' && streams.has(JSON.stringify(message.params?.requestId))) {
      streams.get(JSON.stringify(message.params?.requestId))!.abort();
      return;
    }
    const modernOnly = message.method === 'server/discover' || !!message.method?.startsWith('events/');
    if (modernOnly && !events) {
      // Revision 2026-07-28 is off on this bridge: a client that probes for it keeps to `initialize`.
      if (message.id !== undefined) write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } }));
      return;
    }
    if (message.method === 'events/stream' && message.id !== undefined && message.id !== null) return relayEvents(message as McpStreamRequest);
    const discover = message.method === 'server/discover';
    if (channel && (message.method === 'notifications/initialized' || discover) && !watching) {
      watching = true;
      watchWakes({
        harness,
        session,
        workspace,
        daemon: async () => (state = (await readDaemon()) ?? (await ensureDaemon())),
        notify: ({ url, title }) =>
          write(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'notifications/claude/channel',
              params: { content: wakeNotice(url, title), meta: { artifact_url: url, kind: 'artifact_comments' } },
            }),
          ),
      });
    }
    // A request of revision 2026-07-28 carries its revision, method and name in headers too, which the daemon checks.
    const asMcp = message as McpMessage;
    const modern = requestEra(asMcp, MCP_PROTOCOL_VERSIONS).era === 'modern' ? { ...modernRequestHeaders(asMcp), Accept: 'application/json, text/event-stream' } : {};
    // A request whose answer was lost is sent once more, but a tool call only when it never reached the daemon: once
    // it did, it may have run, and a second one would run it twice (mcp-resend.ts).
    const resend = mayResend(message);
    const unknown = (): void => {
      if (message.id !== undefined) write(JSON.stringify(unknownResult(message.id)));
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${state.url}/mcp`, { method: 'POST', headers: { ...headers(), ...modern }, body: JSON.stringify(message) });
      } catch (error) {
        if (!resend && !neverSent(error)) return unknown();
        state = await ensureDaemon();
        continue;
      }
      if (response.status === 401 && attempt === 0) {
        // The daemon restarted with a new token (e.g. after idle exit): it refused the request before running it.
        // Refresh once and retry.
        await response.body?.cancel().catch(() => undefined);
        state = await ensureDaemon();
        continue;
      }
      try {
        if (response.status === 202) return;
        if (message.method === 'initialize' && initialize) startSampling(response.headers.get('mcp-session-id'));
        let text = await response.text();
        if (channel && (message.method === 'initialize' || discover) && text) {
          // Declare the channel and say what its messages mean.
          try {
            const reply = JSON.parse(text) as { result?: { capabilities?: Record<string, unknown>; instructions?: string } };
            if (reply.result) {
              const capabilities = reply.result.capabilities ?? {};
              capabilities.experimental = { ...((capabilities.experimental as object) ?? {}), 'claude/channel': {} };
              reply.result.capabilities = capabilities;
              reply.result.instructions = `${reply.result.instructions ?? ''}\n\n${CHANNEL_NOTE}`.trim();
              text = JSON.stringify(reply);
            }
          } catch {
            // not JSON: pass it on as it is
          }
        }
        if (text) write(text.replace(/\n/g, ' '));
        return;
      } catch {
        // The daemon answered, and the answer broke off.
        if (!resend) return unknown();
        state = await ensureDaemon();
      }
    }
    if (message.id !== undefined) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32002, message: 'The open-artifacts daemon is not reachable.' } })}\n`);
    }
  };
  /**
   * Relays one `events/stream`: its notifications go to stdout as they come. When the daemon ends the stream (its
   * final result, or the connection breaks) it is opened again once a daemon runs (this does not start one), with the
   * last cursor seen; the client sees a new `notifications/events/active`. An answer that is no stream (an error) is
   * written as it is and ends it, as does `notifications/events/terminated`.
   */
  const relayEvents = async (message: McpStreamRequest): Promise<void> => {
    const key = JSON.stringify(message.id);
    streams.get(key)?.abort();
    const controller = new AbortController();
    streams.set(key, controller);
    const { signal } = controller;
    let cursor: unknown = message.params?.cursor ?? null;
    const pause = (ms: number): Promise<void> =>
      new Promise((done) => {
        const timer = setTimeout(done, ms);
        signal.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
      });
    let fresh = true;
    try {
      while (!signal.aborted) {
        if (!fresh) {
          // Waits for a daemon rather than starting one, as the sampling relay does; a little jitter.
          const running = await readDaemon();
          if (!running) {
            await pause(2000 + Math.random() * 1000);
            continue;
          }
          state = running;
        }
        fresh = false;
        const body = { ...message, params: { ...(message.params ?? {}), cursor } };
        let response: Response;
        try {
          response = await fetch(`${state.url}/mcp`, {
            method: 'POST',
            headers: { ...headers(), ...modernRequestHeaders(body), Accept: 'application/json, text/event-stream' },
            body: JSON.stringify(body),
            signal,
          });
        } catch {
          await pause(1000 + Math.random() * 1000);
          continue;
        }
        if (response.status === 401) {
          await response.body?.cancel().catch(() => undefined);
          await pause(1000);
          continue;
        }
        if (!String(response.headers.get('content-type') ?? '').includes('text/event-stream') || !response.body) {
          const text = await response.text().catch(() => '');
          if (text && !signal.aborted) write(text.replace(/\n/g, ' '));
          return;
        }
        let terminated = false;
        try {
          for await (const { data } of readSse(response.body)) {
            if (!data || signal.aborted) continue;
            let frame: { id?: unknown; method?: string; params?: { cursor?: unknown } };
            try {
              frame = JSON.parse(data) as typeof frame;
            } catch {
              continue;
            }
            // The daemon's final result: it is going away. The stream goes on once it is back.
            if (frame.method === undefined && frame.id !== undefined) continue;
            if (frame.params && 'cursor' in frame.params && frame.params.cursor !== undefined) cursor = frame.params.cursor;
            if (frame.method === 'notifications/events/terminated') terminated = true;
            write(data.replace(/\n/g, ' '));
          }
        } catch {
          // the stream broke: open it again
        }
        if (terminated) return;
        await pause(500 + Math.random() * 1000);
      }
    } finally {
      if (streams.get(key) === controller) streams.delete(key);
    }
  };
  let relaying = false;
  const startSampling = (id: string | null): void => {
    if (!id || id === 'open-artifacts') return;
    samplingSession = id;
    if (relaying) return;
    relaying = true;
    void relaySamplingStream({
      // Waits for a daemon rather than starting one: an idle daemon stays stopped until the client calls.
      target: async () => {
        const running = await readDaemon();
        if (!running) return null;
        if (running.token !== state.token || running.url !== state.url) {
          state = running;
          if (!(await reinitialize())) return null;
        }
        return { url: state.url, headers: headers() };
      },
      reconnect: reinitialize,
      write,
    });
  };
  /** Sends the client's `initialize` again for a new session (the answer is the daemon's, not the client's to read). */
  const reinitialize = async (): Promise<boolean> => {
    if (!initialize) return false;
    samplingSession = null;
    try {
      const response = await fetch(`${state.url}/mcp`, { method: 'POST', headers: headers(), body: initialize });
      await response.text();
      const id = response.headers.get('mcp-session-id');
      if (!response.ok || !id || id === 'open-artifacts') return false;
      samplingSession = id;
      return true;
    } catch {
      return false;
    }
  };
  const lines = createInterface({ input: process.stdin });
  // Calls run concurrently (a wait must not hold the rest); answers go out as they come.
  lines.on('line', (line) => {
    if (line.trim()) void send(line);
  });
  lines.on('close', () => {
    for (const controller of streams.values()) controller.abort();
    setTimeout(() => process.exit(0), 50);
  });
}

/** An `events/stream` request as the bridge relays it. */
type McpStreamRequest = { jsonrpc?: '2.0'; id: string | number; method: 'events/stream'; params?: Record<string, unknown> & { cursor?: unknown } };

/** A harness hook: registers the session and hands it what waited. */
async function hook(event: string | undefined): Promise<void> {
  if (!event) die('hook <event>');
  let input: Record<string, unknown> = {};
  try {
    const text = readFileSync(0, 'utf8');
    input = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    input = {};
  }
  const harness = flag('harness', process.env.OPEN_ARTIFACTS_HARNESS ?? 'mcp');
  // The harness's hook format (its profile's `hookDialect`, see hook-dialects.ts): event names, input and answer.
  const dialect = hookDialectOf(harnessProfile(harness));
  const session = dialect.session(input) ?? sessionFromEnv(harness) ?? null;
  // Devin's hook input names no folder: it sets DEVIN_PROJECT_DIR to the project's root instead. WorkBuddy's
  // SessionStart has no `cwd` either: CODEBUDDY_PROJECT_DIR is the conversation's folder.
  const workspace = dialect.workspace(input) ?? (process.env.DEVIN_PROJECT_DIR || process.env.CODEBUDDY_PROJECT_DIR || null) ?? ownWorkspace();
  const canonical = dialect.event(event);
  const running = await readDaemon();
  if (!running && canonical !== 'SessionStart') return;
  const state = running ?? (await ensureDaemon());
  const take = !dialect.leaves(event, input);
  // In an Orca terminal: the pane, where the daemon types a line to wake the agent when it is idle (orca-wake.ts).
  const pane = orcaPaneKey(process.env.ORCA_PANE_KEY);
  const reply = canonical === 'Stop' ? extractHookReply(input) : null;
  const body = await api<{ messages?: string[] }>(state, 'hook', {
    event: canonical,
    harness,
    session,
    workspace,
    pids: ancestors(process.ppid, 4),
    take,
    ...(pane ? { orca: { pane } } : {}),
    ...(reply ? { reply } : {}),
  }).catch(() => ({ messages: [] }));
  const messages = body.messages ?? [];
  if (!messages.length) return;
  const answer = dialect.answer(event, messages.join('\n\n'), input);
  if (answer) out(answer);
}

/** `open-artifacts chatgpt`: the ChatGPT connector, until stopped. */
async function chatgpt(): Promise<void> {
  const { chatgptSecret, serveChatGpt } = await import('../chatgpt.ts');
  const port = Number(flag('port', '4891'));
  const workspace = resolvePath(flag('workspace') ?? process.cwd());
  const secret = chatgptSecret(argv.includes('--rotate'));
  const server = await serveChatGpt({
    port,
    workspace,
    secret,
    daemon: async () => (await readDaemon()) ?? (await ensureDaemon()),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  const local = `http://127.0.0.1:${port}/mcp/${secret}`;
  out(
    [
      `Open Artifacts for ChatGPT, at ${local}`,
      `New artifacts go under ${workspace}/artifacts/.`,
      '',
      'To add it to ChatGPT on the web:',
      `1. Put it behind HTTPS, e.g. OpenAI's Secure MCP Tunnel or \`cloudflared tunnel --url http://127.0.0.1:${port}\`.`,
      `2. In ChatGPT (chatgpt.com/plugins), add a custom MCP server: the tunnel's https URL followed by /mcp/${secret}, with no authentication.`,
      '3. In a chat, pick the app and ask for a deck, design, board, sheet, dashboard, doc or animation.',
      '',
      'The secret path is the only key: share it with no one; --rotate makes a new one. Stop with Ctrl-C.',
    ].join('\n'),
  );
  const stop = (): void => {
    server.close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
}

async function daemon(sub: string | undefined): Promise<void> {
  switch (sub) {
    case 'run': {
      const { startDaemon } = await import('../daemon.ts');
      const port = flag('port');
      // The signal handlers are in place before the daemon writes `daemon.json`: a signal that comes while it starts
      // is kept and acted on once it has started, so the daemon still closes and removes its files.
      let running: Awaited<ReturnType<typeof startDaemon>> | undefined;
      let asked: NodeJS.Signals | undefined;
      // Type servers in worker threads (node-children.ts) finish their clean-up before the process ends.
      const exit = (): void => void running?.drained().finally(() => process.exit(0));
      const stop = (signal: NodeJS.Signals): void => {
        if (!running) {
          asked ??= signal;
          return;
        }
        running.close(signal);
        exit();
      };
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
      const started = await startDaemon({
        ...(port !== undefined ? { port: Number(port) } : {}),
        ...(process.env.OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY === '1' ? { workspaceFoldersOnly: true } : {}),
      });
      running = started;
      started.on('exit', exit);
      if (asked) return stop(asked);
      process.on('uncaughtException', (error) => started.log(`uncaught: ${error?.stack ?? error}`));
      process.on('unhandledRejection', (error) => started.log(`unhandled: ${(error as Error)?.stack ?? error}`));
      process.stderr.write(`open-artifacts daemon at ${started.origin}\n`);
      return;
    }
    case 'ensure': {
      const { token: _token, ...shown } = await ensureDaemon();
      return out(shown);
    }
    case 'status': {
      const state = await readDaemon();
      if (!state) return out({ running: false, home: openArtifactsHome() });
      const { token: _token, ...shown } = state;
      return out({ running: true, home: openArtifactsHome(), ...shown, ...(await api<object>(state, 'harnesses')) });
    }
    case 'stop': {
      const state = await readDaemon();
      if (!state) return out({ running: false });
      process.kill(state.pid, 'SIGTERM');
      return out({ stopped: state.pid });
    }
    case 'restart': {
      // Every connected app and open page reconnects: the person's to do, not an agent's.
      personOnly('daemon-restart', 'open-artifacts daemon restart');
      try {
        const { stopped, daemon: started } = await restartDaemon();
        const { token: _token, ...shown } = started;
        return out({ ...(stopped ? { stopped: stopped.pid } : {}), ...shown });
      } catch (error) {
        return die(errorText(error));
      }
    }
    default:
      die('daemon run | ensure | status | stop | restart');
  }
}

/**
 * The agent session this command runs in (`agent-session.ts`: the variables agent apps set in their agents' commands),
 * or `null` in a person's own terminal.
 */
// The shipped profiles first, so a harness they name keeps its name; every profile's markers count (the union).
const AGENT = agentSessionOf(process.env, [shippedProfilesDir(), files.harnesses()]);

/**
 * Who this command line is, for the daemon's log of publishing and site changes: the CLI, and the agent session it
 * runs in when there is one (only where the person allowed the act, or it would have been refused here).
 */
function whoHeaders(): Record<string, string> {
  // Under the older names too: a daemon from before the rename still running reads `X-Open-Artifact-Agent`, and refuses
  // the person's acts to an agent session only when it sees it.
  return withLegacyHeaderNames({
    'X-Open-Artifacts-Client': 'cli',
    ...(AGENT ? { 'X-Open-Artifacts-Agent': encodeURIComponent(`${AGENT.harness}${AGENT.session ? ` session ${AGENT.session}` : ''}`) } : {}),
  });
}

/**
 * Ends the command when `act` is the person's to do and it runs inside an agent session they did not allow it in
 * (`agent-session.ts`); `command` is what to give the person to run themselves, `plugin` the agent app's plugin an
 * `agents` command changes (Doubao Work's own agent may install or update Doubao Work's).
 */
function personOnly(act: PersonAct, command: string, remote?: string | null, plugin?: PluginAct | null): void {
  const refusal = personOnlyRefusal(act, AGENT, { remote: remote ?? null, settings: loadSettings(), command, plugin: plugin ?? null });
  if (refusal) die(refusal);
}

/** An error's message, with its fix when it has one. */
function errorText(error: unknown): string {
  const e = error as { message?: unknown; fix?: unknown };
  return `${String(e?.message ?? error)}${typeof e?.fix === 'string' ? `\n  ${e.fix}` : ''}`;
}

/** A Library API call whose body is a file's bytes (`types.preview`, `artifacts.import`); a failure ends the command. */
async function daemonUpload<T>(name: string, bytes: Uint8Array, query: Record<string, string>): Promise<T> {
  const state = await ensureDaemon();
  const url = new URL(`/api/open-artifacts.${name}`, state.url);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...whoHeaders(), Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/octet-stream' },
    body: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as unknown as BodyInit,
  });
  const answer = (await response.json().catch(() => ({ code: 'error', message: `The daemon answered ${response.status}.` }))) as T & { code?: unknown; message?: unknown; fix?: unknown };
  if (answer && typeof answer === 'object' && typeof answer.code === 'string' && typeof answer.message === 'string') {
    die(`${answer.message}${typeof answer.fix === 'string' ? `\n  ${answer.fix}` : ''}`);
  }
  return answer;
}

/**
 * `open-artifacts import <zip | link> [--folder <dir>]`: an artifact's archive or a Motion film's source ZIP, or a copy
 * of an artifact shared to the web or of a design canvas, a slide deck, a design system or a page shared on claude.ai
 * (the daemon downloads it), made into an artifact of this computer.
 */
async function importCommand(file: string | undefined): Promise<void> {
  const folder = flag('folder');
  if (!file) die('import <artifact.zip | copy link | claude.ai artifact link> [--folder <dir>]');
  if (isAddress(file)) {
    out(await daemonCall<{ id: string; url?: string; root?: string; type?: string }>(LIBRARY_ROUTES.import, { url: file, ...(folder ? { folder: resolvePath(folder) } : {}) }));
    return;
  }
  let bytes: Buffer;
  const path = resolvePath(file);
  try {
    bytes = readFileSync(path);
  } catch (error) {
    die(`import: cannot read ${path} (${(error as Error).message})`);
  }
  const answer = await daemonUpload<{ id: string; url?: string; root?: string; type?: string }>(LIBRARY_ROUTES.import, bytes, { name: path, ...(folder ? { folder: resolvePath(folder) } : {}) });
  out(answer);
}

/** A Library API call whose failure (`{code, message}`) ends the command. */
async function daemonCall<T>(name: string, body?: unknown): Promise<T> {
  const state = await ensureDaemon();
  const answer = await api<T & { code?: unknown; message?: unknown; fix?: unknown }>(state, name, body, { headers: whoHeaders() });
  if (answer && typeof answer === 'object' && typeof answer.code === 'string' && typeof answer.message === 'string') {
    die(`${answer.message}${typeof answer.fix === 'string' ? `\n  ${answer.fix}` : ''}`);
  }
  return answer;
}

/** What `account` and `share` (`cli-share.ts`) are given: daemon calls whose failure is thrown, not printed. */
function shareIo(): ShareCommandIo {
  return {
    args: argv,
    out,
    say: (line) => void process.stderr.write(`${line}\n`),
    personOnly: (act, command, remote) => personOnly(act, command, remote),
    call: async <T,>(name: string, body?: unknown, query?: Record<string, string | undefined>): Promise<T> => {
      const state = await ensureDaemon();
      const answer = await api<T & { code?: unknown; message?: unknown; fix?: unknown }>(state, name, body, { headers: whoHeaders(), ...(query ? { query } : {}) });
      if (answer && typeof answer === 'object' && typeof answer.code === 'string' && typeof answer.message === 'string') {
        throw Object.assign(new Error(answer.message), {
          code: answer.code,
          ...(typeof answer.fix === 'string' ? { fix: answer.fix } : {}),
          // A move into or out of a shared folder: what it changes, for the person to confirm.
          ...((answer as { preview?: unknown }).preview !== undefined ? { preview: (answer as { preview?: unknown }).preview } : {}),
          // A hand-off note written over another one: the one there now.
          ...((answer as { current?: unknown }).current !== undefined ? { current: (answer as { current?: unknown }).current } : {}),
        });
      }
      return answer;
    },
    interactive: !!process.stdin.isTTY && !!process.stdout.isTTY,
    ask,
  };
}

/** Ends the command with an error from `account` or `share`, and its fix. */
function shareFailed(error: unknown): never {
  if (error instanceof CommandEnded) throw error;
  die(errorText(error));
}

/** `open-artifacts remote ...`: the cloud remotes this daemon is linked to. */
async function remote(sub: string | undefined): Promise<void> {
  switch (sub) {
    case 'add': {
      const insecureHttp = argv.includes('--insecure-http');
      // `--no-browser`: print the address and the code and open nothing (scripts, a remote shell, an agent's terminal).
      const noBrowser = argv.includes('--no-browser');
      const [name, host] = argv.filter((a) => a !== '--insecure-http' && a !== '--no-browser');
      if (!name || !host) die('remote add <name> <https://host> [--insecure-http] [--no-browser]');
      personOnly('remote-add', `open-artifacts remote add ${name} ${host}${insecureHttp ? ' --insecure-http' : ''}${noBrowser ? ' --no-browser' : ''}`);
      const started = await daemonCall<{ host: string; user_code: string; verification_uri_complete: string; opened: boolean; warning?: string }>('remotes.add', {
        name,
        host,
        ...(insecureHttp ? { insecureHttp: true } : {}),
        ...(noBrowser ? { browse: false } : {}),
      });
      if (started.warning) process.stderr.write(`Warning: ${started.warning}\n`);
      process.stderr.write(
        started.opened
          ? `Opened ${started.verification_uri_complete} in your browser: check that it shows the code ${started.user_code}, then approve.\nWaiting for the approval...\n`
          : `Open ${started.verification_uri_complete} in a browser where you are signed in to the site, check that it shows the code ${started.user_code}, then approve.\nWaiting for the approval...\n`,
      );
      for (;;) {
        const result = await daemonCall<{ status: 'done' | 'pending'; user?: { name?: string; email?: string; id?: string } }>('remotes.add.wait', { name, ms: 25_000 });
        if (result.status === 'done') {
          const who = result.user?.email || result.user?.name || result.user?.id || 'you';
          return out(`Linked ${name} (${started.host}) as ${who}.`);
        }
      }
    }
    case 'list':
    case undefined: {
      const { remotes } = await daemonCall<{ remotes: RemoteStatus[] }>('remotes');
      if (!remotes.length) return out('No remotes. Add one: open-artifacts remote add <name> <https://host>');
      // The default remote ends with a `default` column.
      return out(
        remotes
          .map((r) => `${r.name}\t${r.host}\t${r.signedIn ? (r.user?.email ?? r.user?.name ?? 'signed in') : 'not signed in'}\t${r.artifacts.length} published${r.default ? '\tdefault' : ''}`)
          .join('\n'),
      );
    }
    case 'status': {
      // `--json`: the daemon's answer, `{remotes: [...], cloud: {...}}`.
      const answer = await daemonCall<{ remotes: RemoteStatus[]; cloud?: CloudStatus; presetProblem?: string }>('remotes');
      return out(argv.includes('--json') ? answer : remoteStatusText(answer.remotes, answer.cloud, answer.presetProblem));
    }
    case 'default': {
      const clear = argv.includes('--clear');
      const name = argv.find((a) => a !== '--clear');
      if (!clear && !name) die('remote default <name> | --clear');
      personOnly('remote-default', `open-artifacts remote default ${clear ? '--clear' : name}`);
      const { cloud } = await daemonCall<{ cloud: CloudStatus }>('cloud.settings', { default: clear ? null : name });
      if (cloud.default) return out(`The default remote is ${cloud.default}.`);
      return out(
        `No default remote: publish asks which one (--remote <name>)${cloud.publish === 'auto' ? ', and automatic publishing has nowhere to go until you choose one (open-artifacts remote default <name>)' : ''}.`,
      );
    }
    case 'auto': {
      const [mode] = argv;
      if (mode !== 'on' && mode !== 'off') die('remote auto on|off');
      personOnly('remote-auto', `open-artifacts remote auto ${mode}`);
      const { cloud } = await daemonCall<{ cloud: CloudStatus }>('cloud.settings', { publish: mode === 'on' ? 'auto' : 'manual' });
      if (cloud.publish === 'manual') return out('New artifacts are published only when you publish them.');
      return out(
        cloud.default
          ? `New artifacts are now published to ${cloud.default} by themselves (artifacts made before are left as they are).`
          : 'Automatic publishing is on, but there is no default remote yet: add one (open-artifacts remote add) or choose one (open-artifacts remote default <name>).',
      );
    }
    case 'sync': {
      // Sync now: each site's offline copy, then every published artifact, waited for; then the status.
      const name = argv.find((a) => a !== '--json');
      const answer = await daemonCall<{ remotes: RemoteStatus[]; synced: string[]; artifacts: number }>('remotes.sync', name ? { name } : {});
      if (argv.includes('--json')) return out(answer);
      return out(`Synced ${answer.artifacts} artifact${answer.artifacts === 1 ? '' : 's'} with ${answer.synced.join(', ') || 'no site'}.\n\n${remoteStatusText(answer.remotes)}`);
    }
    case 'remove': {
      const force = argv.includes('--force');
      const name = argv.find((a) => a !== '--force' && a !== '--json');
      if (!name) die('remote remove <name> [--force] [--json]');
      personOnly('remote-remove', `open-artifacts remote remove ${name}${force ? ' --force' : ''}`);
      const removed = await daemonCall<{ removed: string; unlinked: string[]; autoPublishOff?: boolean; default?: string | null }>('remotes.remove', { name, force });
      return out(argv.includes('--json') ? removed : remoteRemovedText(removed));
    }
    default:
      die('remote add <name> <https://host> [--insecure-http] [--no-browser] | list | status [--json] | sync [<name>] [--json] | remove <name> [--force] [--json] | default <name>|--clear | auto on|off');
  }
}

/** Asks a question at the terminal and resolves with the answer. */
function ask(question: string): Promise<string> {
  return new Promise((done) => {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    lines.question(question, (answer) => {
      lines.close();
      done(answer);
    });
    lines.on('close', () => done(''));
  });
}

/**
 * `open-artifacts publish <id|folder> [--remote <name>]`. Inside an agent session it is refused unless the person let
 * agents publish to that remote (`agent-session.ts`). A dashboard with live queries goes up without its rows unless the
 * person says yes at the terminal (the Share panel's question); an agent session never says it.
 */
async function publish(target: string | undefined): Promise<void> {
  const name = flag('remote');
  const withType = argv.includes('--with-type');
  if (!target) die('publish <artifact id | folder> [--remote <name>] [--with-type]');
  const isId = /^(open-artifacts:\/\/artifact\/)?art_[0-9a-z]+$/.test(currentArtifactsUrl(target));
  const command = `open-artifacts publish ${target}${name ? ` --remote ${name}` : ''}${withType ? ' --with-type' : ''}`;
  if (AGENT) {
    // Publishing its type is never an agent's, whatever the site allows.
    if (withType) personOnly('type-publish', command);
    // Which site it would go to decides whether the person allowed it: the one named, else the default.
    const remote = name ?? (await daemonCall<{ cloud?: CloudStatus }>('remotes')).cloud?.default ?? null;
    personOnly('publish', command, remote);
  }
  // A folder that holds an artifact the daemon does not know yet is added first (adopt), and says so.
  const answer = await daemonCall<{
    url: string;
    id: string;
    view_url: string;
    remote: string;
    adopted?: { type: string; title: string; root: string };
    data?: { live: boolean; publish: boolean };
  }>('artifacts.publish', {
    ...(isId ? { id: target } : { folder: resolvePath(target), adopt: true }),
    ...(name ? { remote: name } : {}),
    ...(withType ? { withType: true } : {}),
  });
  if (answer.adopted) out(`Added ${answer.adopted.root} as ${answer.url} (${answer.adopted.type}, "${answer.adopted.title}").`);
  out(`Published to ${answer.remote}: ${answer.view_url}`);
  const choice = dataChoice({
    live: answer.data?.live === true,
    confirmed: answer.data?.publish === true,
    agent: AGENT,
    interactive: !!process.stdin.isTTY && !!process.stdout.isTTY,
  });
  if (choice === 'none') return;
  if (choice === 'ask') {
    if (saidYes(await ask(DATA_QUESTION))) {
      await daemonCall<unknown>('artifacts.data', { id: answer.id, publish: true });
      return out('Its data is published too: this computer runs its live queries and puts the rows on the site.');
    }
    return out(`Its data stays on this computer: the page there shows no figures. Publish it later from the dashboard's Share panel, or run open-artifacts publish ${answer.id} again.`);
  }
  out(dataLeftOut(answer.id, choice));
}

/** `open-artifacts types …`: list, make, check and manage types (`type-authoring.ts`). */
/** USAGE's `types` lines: each `open-artifacts types …` line and the indented lines that go on from it. */
function typesUsage(lines: string[], i: number): boolean {
  for (let j = i; j >= 0; j--) {
    if (!lines[j]!.startsWith(' ')) return lines[j]!.startsWith('open-artifacts types ');
  }
  return false;
}

async function types(sub: string | undefined): Promise<void> {
  switch (sub ?? 'list') {
    case 'list': {
      const registry = new TypeRegistry(loadSettings);
      const workspace = flag('workspace') ?? process.cwd();
      out(
        registry.list(workspace, { includeShadowed: true }).map((t) => ({
          id: t.id,
          title: t.title,
          scope: t.scope,
          // Where it came from: shipped with Open Artifacts, a folder on this computer, or installed (and from where).
          ...typeSourceOf(t),
          version: t.version,
          uid: t.uid,
          runtime: t.runtime,
          runnable: t.runnable,
          enabled: t.enabled,
          shadowedBy: t.shadowedBy,
          ...(t.scope === 'project' ? { trusted: t.trusted } : {}),
          dir: t.dir,
          problems: t.problems,
        })),
      );
      registry.close();
      return;
    }
    case 'new': {
      const scope = flag('scope');
      const template = flag('template');
      const name = flag('name');
      const [id] = argv;
      if (!id) die('types new <id> [--scope user|project] [--template page|data] [--name <name>]');
      const cwd = process.cwd();
      return out(await daemonCall<TypesNewResponse>(LIBRARY_ROUTES.typesNew, { id, scope, template, name, project: cwd, workspace: cwd }));
    }
    case 'check': {
      const workspace = flag('workspace') ?? process.cwd();
      const forShare = argv.includes('--for-share');
      const [target] = argv.filter((a) => a !== '--for-share');
      if (!target) die('types check <id|folder> [--for-share]');
      const settings = loadSettings();
      const registry = new TypeRegistry(() => settings);
      try {
        const result = checkType(typeDirOf(target, registry, workspace), { settings, registry, workspace, forShare });
        out(result);
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        die((error as Error).message);
      } finally {
        registry.close();
      }
      return;
    }
    case 'from': {
      const id = flag('id');
      const scope = flag('scope');
      const name = flag('name');
      const [target] = argv;
      if (!target || !id) die('types from <page artifact url|id | saved page folder|.html> --id <id> [--scope user|project] [--name <name>]');
      const cwd = process.cwd();
      // A path that is there is a saved page (a folder, or an .html file); anything else names a page artifact.
      const saved = !/^(art_|open-artifacts:\/\/)/.test(target) && existsSync(resolvePath(target));
      const from = saved ? { path: resolvePath(target) } : { artifact: target };
      return out(await daemonCall<TypesFromResponse>(LIBRARY_ROUTES.typesFrom, { ...from, id, scope, name, project: cwd, workspace: cwd }));
    }
    case 'enable':
    case 'disable': {
      const [id] = argv;
      if (!id) die(`types ${sub} <id>`);
      personOnly(sub === 'enable' ? 'type-enable' : 'type-disable', `open-artifacts types ${sub} ${id}`);
      return out(await daemonCall<TypesSettingResponse>(sub === 'enable' ? LIBRARY_ROUTES.typesEnable : LIBRARY_ROUTES.typesDisable, { id }));
    }
    case 'trust':
    case 'untrust': {
      const dir = resolvePath(argv[0] ?? process.cwd());
      personOnly(sub === 'trust' ? 'type-trust' : 'type-untrust', `open-artifacts types ${sub} ${dir}`);
      return out(await daemonCall<TypesSettingResponse>(LIBRARY_ROUTES.typesTrust, { dir, trusted: sub === 'trust' }));
    }
    case 'pack': {
      const outFile = flag('out');
      const workspace = flag('workspace') ?? process.cwd();
      const [target] = argv;
      if (!target) die('types pack <id|folder> [--out <file|folder>]');
      const settings = loadSettings();
      const registry = new TypeRegistry(() => settings);
      try {
        const packed = await packType(typeDirOf(target, registry, workspace), { settings, registry, workspace, ...(outFile ? { out: outFile } : {}) });
        out({ file: packed.file, sha256: packed.sha256, bytes: packed.bytes, id: packed.id, version: packed.version, files: packed.files });
      } catch (error) {
        die(errorText(error));
      } finally {
        registry.close();
      }
      return;
    }
    case 'install':
    case 'update': {
      const as = flag('as');
      const yes = argv.includes('--yes');
      const [target] = argv.filter((a) => a !== '--yes');
      if (!target) die(sub === 'install' ? 'types install <file.oatype|https://…> [--as <id>] [--yes]' : 'types update <id> [--yes]');
      const command = sub === 'install' ? `open-artifacts types install ${target}${as ? ` --as ${as}` : ''}` : `open-artifacts types update ${target}`;
      personOnly(sub === 'install' ? 'type-install' : 'type-update', command);
      let preview: TypePackagePreview;
      if (sub === 'update') preview = await daemonCall<TypePackagePreview>(LIBRARY_ROUTES.typesUpdate, { id: target });
      else if (isAddress(target)) preview = await daemonCall<TypePackagePreview>(LIBRARY_ROUTES.typesPreview, { url: target, ...(as ? { as } : {}) });
      else {
        let loaded: { bytes: Uint8Array; source: string };
        try {
          loaded = await loadTypePackage(target);
        } catch (error) {
          die(errorText(error));
        }
        preview = await daemonUpload<TypePackagePreview>(LIBRARY_ROUTES.typesPreview, loaded.bytes, { name: loaded.source, ...(as ? { as } : {}) });
      }
      process.stderr.write(`${previewText(preview)}\n`);
      if (!yes) {
        if (!process.stdin.isTTY || !process.stdout.isTTY) die(`Nothing was ${sub === 'install' ? 'installed' : 'updated'}: there is no terminal to ask at. Read the above, then run ${command} --yes.`);
        if (!saidYes(await ask(`${sub === 'install' ? 'Install' : 'Update'} ${preview.name} ${preview.version} as ${preview.id}? [y/N] `))) return out('Nothing was changed.');
      }
      const done = await daemonCall<object>(sub === 'install' ? LIBRARY_ROUTES.typesInstall : LIBRARY_ROUTES.typesUpdate, { sha256: preview.sha256, ...(sub === 'install' ? (as ? { as } : {}) : { id: target }) });
      return out(done);
    }
    case 'publish':
    case 'unpublish': {
      const remote = flag('remote');
      const visibility = sub === 'publish' ? flag('visibility') : undefined;
      const [id] = argv;
      if (!id) die(sub === 'publish' ? 'types publish <id> [--remote <site>] [--visibility private|site|link]' : 'types unpublish <id> [--remote <site>]');
      if (visibility !== undefined && visibility !== null && !['private', 'site', 'link'].includes(visibility)) die('--visibility is private, site or link.');
      const command = `open-artifacts types ${sub} ${id}${remote ? ` --remote ${remote}` : ''}${visibility ? ` --visibility ${visibility}` : ''}`;
      personOnly(sub === 'publish' ? 'type-publish' : 'type-unpublish', command);
      if (sub === 'unpublish') {
        const gone = await daemonCall<TypesUnpublishResponse>(LIBRARY_ROUTES.typesUnpublish, { id, ...(remote ? { remote } : {}) });
        process.stderr.write(
          gone.removed
            ? `Removed ${gone.id} from ${gone.remote} (${gone.host}): no artifact there used it.\n`
            : `Unpublished ${gone.id} on ${gone.remote} (${gone.host}): no longer listed and no new artifacts of it; the ${gone.artifacts} artifact(s) of it there keep opening.\n`,
        );
        return out(gone);
      }
      const done = await daemonCall<TypesPublishResponse>(LIBRARY_ROUTES.typesPublish, { id, workspace: flag('workspace') ?? process.cwd(), ...(remote ? { remote } : {}), ...(visibility ? { visibility } : {}) });
      process.stderr.write(`${done.change === 'unchanged' ? 'Already on' : done.change === 'new' ? 'Published to' : `Published version ${done.type.version} (was ${done.previous}) to`} ${done.remote} (${done.host}): ${done.type.id} ${done.type.version}, visibility ${done.type.visibility}.\n`);
      return out(done);
    }
    case 'uninstall': {
      const [id] = argv;
      if (!id) die('types uninstall <id>');
      personOnly('type-uninstall', `open-artifacts types uninstall ${id}`);
      return out(await daemonCall<object>(LIBRARY_ROUTES.typesUninstall, { id }));
    }
    default:
      die('types [list] | new <id> | check <id|folder> [--for-share] | from <page> --id <id> | enable <id> | disable <id> | trust [<dir>] | untrust [<dir>] | pack <id|folder> [--out <file>] | install <file|https://…> [--as <id>] [--yes] | update <id> [--yes] | uninstall <id> | publish <id> [--remote <site>] [--visibility private|site|link] | unpublish <id> [--remote <site>]');
  }
}

/** `open-artifacts harness …`: the harness profiles in `<home>/harnesses/`. */
function harnessCommand(sub: string | undefined): void {
  switch (sub) {
    case 'add': {
      const [file] = argv;
      if (!file) die('harness add <profile.json>');
      // Standing configuration, which may carry a command the daemon runs (`nudge`): the person's to add.
      personOnly('harness-add', `open-artifacts harness add ${resolvePath(file)}`);
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(resolvePath(file), 'utf8'));
      } catch (error) {
        die(`harness add: cannot read ${file} as JSON (${(error as Error).message})`);
      }
      const added = addUserProfile(raw);
      const replaced = added.replaced === 'adapter' ? ' (in place of the one its adapter reported)' : added.replaced === 'user' ? ' (in place of your earlier one)' : '';
      return out(`Added the profile of ${added.name}: ${added.file}${replaced}`);
    }
    case 'list': {
      const json = argv.includes('--json');
      const list = listProfiles();
      if (json) return out(list);
      if (!list.length) return out('No harness profiles.');
      const width = Math.max(...list.map((p) => p.name.length));
      return out(list.map((p) => `${p.name.padEnd(width)}  ${p.source.padEnd(7)}  ${p.title}${p.source !== 'shipped' ? `  ${p.file}` : ''}`).join('\n'));
    }
    case 'remove': {
      const [name] = argv;
      if (!name) die('harness remove <name>');
      personOnly('harness-remove', `open-artifacts harness remove ${name}`);
      const removed = removeProfile(name);
      return out(`Removed ${removed.file}${harnessProfile(name).source === 'shipped' ? '; the shipped profile is in effect again' : ''}.`);
    }
    default:
      die('harness add <profile.json> | list [--json] | remove <name>');
  }
}

/** `open-artifacts config …`: reading needs no daemon; a change goes through it, so the running daemon has it at once. */
async function config(sub: string | undefined): Promise<void> {
  const take = (name: string): boolean => {
    const i = argv.indexOf(`--${name}`);
    if (i >= 0) argv.splice(i, 1);
    return i >= 0;
  };
  const workspace = resolvePath(flag('workspace') ?? process.cwd());
  switch (sub) {
    case undefined:
    case 'list':
    case 'get': {
      const harness = flag('harness') ?? process.env.OPEN_ARTIFACTS_HARNESS ?? AGENT?.harness ?? null;
      const listed = configList(workspace, harness, harness ? harnessProfile(harness).policy?.artifacts : undefined);
      if (sub !== 'get') return out(listed);
      const [key] = argv;
      if (!key) die('config get <key>');
      const found = listed.values[key];
      if (!found) die(`${key} is not a key config knows. Keys: ${CONFIG_KEYS.join(', ')}.`);
      return out(typeof found.value === 'string' ? found.value : JSON.stringify(found.value));
    }
    case 'set':
    case 'unset': {
      const project = take('project');
      const local = take('local');
      if (project && local) die("--project (the repository's file, for everyone) or --local (yours, for this project): not both.");
      const [key, value] = argv;
      if (!key || (sub === 'set' && value === undefined)) die(sub === 'set' ? 'config set <key> <value> [--project | --local]' : 'config unset <key> [--project | --local]');
      const scope: ConfigScope = project ? 'project' : local ? 'local' : 'user';
      personOnly('config-set', `open-artifacts config ${sub} ${key}${sub === 'set' ? ` ${value}` : ''}${project ? ' --project' : local ? ' --local' : ''}`);
      const request: ConfigSetRequest = { key, value: sub === 'set' ? value! : null, scope, workspace };
      const done = await daemonCall<ConfigSetResponse>(LIBRARY_ROUTES.configSet, request);
      const where = done.scope === 'project' ? `this project's settings (${done.file})` : done.scope === 'local' ? `your settings for the project ${done.project} (${done.file})` : `your settings (${done.file})`;
      return out(done.value === null ? `${done.key} removed from ${where}.` : `${done.key} = ${typeof done.value === 'string' ? done.value : JSON.stringify(done.value)} in ${where}.`);
    }
    default:
      die('config [list] | get <key> | set <key> <value> [--project | --local] | unset <key> [--project | --local]');
  }
}

async function main(): Promise<void> {
  const [command, sub] = argv.splice(0, 2);
  switch (command) {
    case 'daemon':
      return daemon(sub);
    case 'mcp':
      if (sub) argv.unshift(sub);
      return mcpBridge();
    case 'types':
      if (sub === '--help' || sub === '-h' || sub === 'help') return out(USAGE.split('\n').filter((line, i, lines) => typesUsage(lines, i)).join('\n'));
      // `types --workspace <dir>` lists, as `types list` does.
      if (sub?.startsWith('--')) {
        argv.unshift(sub);
        return types('list');
      }
      return types(sub);
    case 'artifact':
      return tool('Artifact', toolJson(command, sub));
    case 'data':
      return tool('ArtifactData', toolJson(command, sub));
    case 'comments':
      return tool('ArtifactComments', toolJson(command, sub));
    case 'open':
      if (!sub) die('open <open-artifacts://artifact/… | art_…>');
      return tool('Artifact', JSON.stringify({ action: 'open', url: sub }));
    case 'wait': {
      if (sub) argv.unshift(sub);
      const timeout = Number(flag('timeout', '600000'));
      return tool('ArtifactComments', JSON.stringify({ action: 'wait', timeout_ms: timeout }));
    }
    case 'hook':
      return hook(sub);
    case 'watch':
      if (sub) argv.unshift(sub);
      return watch();
    case 'chatgpt':
      if (sub) argv.unshift(sub);
      return chatgpt();
    case 'home':
      return out(openArtifactsHome());
    case 'config':
      // `config --workspace <dir>` lists, as `config list` does.
      if (sub?.startsWith('--')) {
        argv.unshift(sub);
        return config('list');
      }
      return config(sub);
    case 'skill':
      return out(
        skillCommand(sub, (name) => flag(name), (name) => {
          const i = argv.indexOf(`--${name}`);
          if (i >= 0) argv.splice(i, 1);
          return i >= 0;
        }),
      );
    case 'harness':
      if (sub === '--stdio' || argv.includes('--stdio')) {
        if (sub && sub !== '--stdio') argv.unshift(sub);
        argv.splice(argv.indexOf('--stdio'), argv.includes('--stdio') ? 1 : 0);
        const name = flag('harness');
        if (!name) die('harness --stdio --harness <name>');
        return runStdioBridge({ harness: name, input: process.stdin, output: process.stdout, log: (line) => void process.stderr.write(`${line}\n`) }).then(() => process.exit(0));
      }
      return harnessCommand(sub);
    case 'runtime':
      // An error prints its fix line too.
      return runtimeCommand(sub, { args: argv, out, personOnly: (act, command) => personOnly(act, command) }).catch((error: unknown) => {
        if (error instanceof CommandEnded) throw error;
        const { message, fix } = error as { message?: string; fix?: string };
        die(`${message ?? String(error)}${fix ? `\n  ${fix}` : ''}`);
      });
    case 'agents':
      return agentsCommand(sub, { args: argv, out, personOnly: (act, command, plugin) => personOnly(act, command, null, plugin) }).then(
        (code) => void (process.exitCode = code || process.exitCode),
        (error: unknown) => {
          if (error instanceof CommandEnded) throw error;
          die(errorText(error));
        },
      );
    case 'doctor': {
      if (sub) argv.unshift(sub);
      const json = argv.includes('--json');
      const report = await runDoctor({ checks: DOCTOR_CHECKS, harness: flag('harness') ?? null, session: flag('session') ?? null, workspace: resolvePath(flag('workspace') ?? process.cwd()) });
      out(json ? report : doctorText(report));
      if (!report.ok) process.exitCode = 1;
      return;
    }
    case 'remote':
      return remote(sub);
    case 'account':
      return accountCommand(sub, shareIo()).catch(shareFailed);
    case 'share':
      return shareCommand(sub, shareIo()).catch(shareFailed);
    case 'site':
      return siteCommand(sub, shareIo()).catch(shareFailed);
    case 'folder':
    case 'folders':
      return folderCommand(sub, { ...shareIo(), agent: AGENT ? { harness: AGENT.harness, session: AGENT.session } : null, cwd: process.cwd() }).catch(shareFailed);
    case 'trash':
      return trashCommand(sub, shareIo()).catch(shareFailed);
    case 'history': {
      const result = historyCommand(sub === undefined ? argv : [sub, ...argv]);
      if (result.code) die(result.out);
      // A warning is not a failure (a restore that happened, whose staging folder is left): stderr, exit 0.
      if (result.warning) process.stderr.write(`Warning: ${result.warning}\n`);
      return out(result.out);
    }
    case 'publish':
      return publish(sub);
    case 'import':
      return importCommand(sub);
    case 'unpublish': {
      if (!sub) die('unpublish <artifact id>');
      if (AGENT) {
        // The site it is on decides whether the person allowed it.
        const record = await api<{ remote?: { name?: string } | null }>(await ensureDaemon(), 'artifact', undefined, { query: { id: sub } }).catch(() => null);
        personOnly('unpublish', `open-artifacts unpublish ${sub}`, record?.remote?.name ?? null);
      }
      const answer = await daemonCall<{ url: string; view_url: string }>('artifacts.unpublish', { id: sub });
      return out(`Unpublished ${answer.url}; it opens at ${answer.view_url} again.`);
    }
    case '--version':
    case '-v':
      return out(pkg.version);
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      return out(USAGE);
    default:
      die(`unknown command ${command}; open-artifacts help`);
  }
}

main().catch((error: unknown) => {
  if (!(error instanceof CommandEnded)) process.stderr.write(`open-artifacts: ${(error as Error)?.message ?? String(error)}\n`);
  endProcess(error instanceof CommandEnded ? error.code : 1);
});
