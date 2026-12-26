/**
 * The action matrix: which agent tools and actions the local daemon and a hosted server offer, and what differs on the
 * hosted one. Rendered from the definitions in code, never written by hand:
 *
 * - local tools and actions: the protocol's {@link TOOL_DEFINITIONS} (what the daemon lists in `tools/list`);
 * - hosted tools and actions: {@link HostTools.definitions}, with and without the optional services;
 * - the arguments each hosted action takes, and what the host refuses: {@link HOSTED_ARGS}, {@link HOSTED_URL_ARGS},
 *   {@link HOSTED_REFUSALS}, which `tools.ts` enforces;
 * - type actions (`Artifact call`): the type server's list per type ({@link actionsOfType}) against what the host
 *   offers ({@link mcpActionsOf} and {@link SNAPSHOT_LINK_ACTION});
 * - `page` actions: the frame host's {@link localFrameActions} against what the host lists for a page, the visible
 *   {@link frameActions} and {@link SNAPSHOT_PAGE_ACTION};
 * - what the daemon refuses because only a hosted server has it: the protocol's {@link LOCAL_REFUSALS}, which
 *   `packages/daemon/src/tools.ts` enforces.
 *
 * `node scripts/build-action-matrix.mjs` writes it to {@link ACTION_MATRIX_FILE}; `test/action-matrix.test.ts` fails
 * when the file is stale.
 */

import { LOCAL_REFUSALS, TOOL_DEFINITIONS, TOOL_SCHEMAS, type LocalRefusal, type ToolName } from '@openartifactsai/protocol';
import { frameActions } from '@openartifactsai/server-sdk/frame/core';
import { localFrameActions } from '@openartifactsai/server-sdk/frame/snapshot-action';
import { actionsOfType, TYPES, type TypeName } from '@openartifactsai/type-server';
import { LINK_REFUSED_ACTIONS } from '../core/link/routes.ts';
import { HOSTED_ARGS, HOSTED_REFUSALS, HOSTED_URL_ARGS, HostTools, MCP_WAIT_CAP_MS, SNAPSHOT_BOARD_NOTE, SNAPSHOT_LINK_ACTION, SNAPSHOT_PAGE_ACTION, type HostedRefusal, type HostToolsOptions } from '../core/mcp/tools.ts';
import type { McpServices } from '../core/mcp/services.ts';
import { mcpActionsOf } from './mcp.ts';

/** Where the matrix is kept, relative to the repository root. */
export const ACTION_MATRIX_FILE = 'docs/references/mcp-action-matrix.md';

/** The optional services that add hosted tools or actions, and how the matrix names the condition. */
const HOSTED_OPTIONS: ReadonlyArray<{ when: string; services: Partial<McpServices> }> = [
  { when: 'when the server can delete artifacts for good', services: { removeArtifact: async () => undefined } },
  { when: 'when the server can copy artifacts', services: { copyPage: async () => ({ files: 0, bytes: 0 }), removeArtifact: async () => undefined } },
  { when: 'when the server takes archive attachments', services: { archiveImports: {} as McpServices['archiveImports'] } },
];

/** Tools the daemon offers only to some clients (decided in `packages/daemon`, which the host does not import). */
const LOCAL_CONDITIONAL_TOOLS: Readonly<Record<string, string>> = {
  ShowArtifact: 'for a client that shows MCP Apps',
};

/** What a hosted action does differently, where its arguments do not say it (the code is in `core/mcp/tools.ts`). */
export const HOSTED_NOTES: Readonly<Record<string, string>> = {
  'Artifact open': 'Shows no page: returns `view_url` for the person (`opened: false`).',
  'Artifact share': 'Only reports how it is shared (access, links, people); the person changes sharing in the Share panel.',
  'Artifact call': 'Type actions: see the type actions table.',
  'Artifact empty_trash': 'Without `plan`, a preview that deletes nothing; with the preview\'s `plan` and `confirm: true`, deletes exactly those trashed artifacts of the person for good, with a result for each.',
  'ArtifactComments wait': `Holds the request at most ${MCP_WAIT_CAP_MS / 1000} s.`,
};

/** A {@link HostTools} that can list its tools and refuse what the host does not run (nothing it reaches is real). */
export function stubHostTools(services: Partial<McpServices> = {}): HostTools {
  const options = {
    ctx: { catalog: {}, now: () => new Date(0) },
    services,
    config: {},
    agent: { id: 'agent', scopes: [] },
  } as unknown as HostToolsOptions;
  return new HostTools(options);
}

interface ToolEntry {
  name: string;
  actions: string[];
}

const actionsOf = (tool: Record<string, unknown>): string[] => {
  const schema = tool.inputSchema as { properties?: { action?: { enum?: readonly string[] } } } | undefined;
  return [...(schema?.properties?.action?.enum ?? [])];
};

const toolsOf = (list: ReadonlyArray<Record<string, unknown>>): ToolEntry[] => list.map((tool) => ({ name: String(tool.name), actions: actionsOf(tool) }));

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const code = (names: readonly string[]): string => names.map((name) => `\`${name}\``).join(', ');
const row = (cells: readonly string[]): string => `| ${cells.map(cell).join(' | ')} |`;
const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] => [row(head), row(head.map(() => '---')), ...rows.map(row)];

/** The hosted tools: those always listed, and per tool or action the condition that adds it. */
function hostedTools(): { tools: ToolEntry[]; when: Map<string, string> } {
  const base = toolsOf(stubHostTools().definitions());
  const when = new Map<string, string>();
  const tools = base.map((tool) => ({ name: tool.name, actions: [...tool.actions] }));
  for (const option of HOSTED_OPTIONS) {
    for (const tool of toolsOf(stubHostTools(option.services).definitions())) {
      const known = tools.find((t) => t.name === tool.name);
      if (!known) {
        tools.push({ name: tool.name, actions: [...tool.actions] });
        when.set(tool.name, option.when);
        continue;
      }
      for (const action of tool.actions) {
        if (known.actions.includes(action)) continue;
        known.actions.push(action);
        when.set(`${tool.name} ${action}`, option.when);
      }
    }
  }
  return { tools, when };
}

/** The refusal of a whole hosted action, if the host refuses it. */
export function actionRefusal(tool: string, action: string): HostedRefusal | undefined {
  return (Object.values(HOSTED_REFUSALS) as HostedRefusal[]).find((r) => r.tool === tool && r.action === action && r.arg === undefined);
}

/** The daemon's refusal of a whole hosted-only action, if it refuses it. */
export function localActionRefusal(tool: string, action: string): LocalRefusal | undefined {
  return (Object.values(LOCAL_REFUSALS) as LocalRefusal[]).find((r) => r.tool === tool && r.arg === undefined && r.action.split(', ').includes(action));
}

/** The arguments a hosted action takes, as {@link HOSTED_ARGS} and {@link HOSTED_URL_ARGS} say; undefined when none is listed. */
export function hostedArgsOf(tool: string, action: string): { plain: readonly string[]; withUrl?: readonly string[] } | undefined {
  const byAction = (HOSTED_ARGS as Record<string, Record<string, readonly string[]>>)[tool];
  const plain = byAction && Object.hasOwn(byAction, action) ? byAction[action]! : undefined;
  if (!plain) return undefined;
  const withUrl = tool === 'Artifact' && Object.hasOwn(HOSTED_URL_ARGS, action) ? (HOSTED_URL_ARGS as Record<string, readonly string[]>)[action] : undefined;
  return withUrl ? { plain, withUrl } : { plain };
}

/** What the hosted column says about a tool action. */
function hostedCell(tool: string, action: string, listed: boolean, when: string | undefined): string {
  if (!listed) return 'no';
  const refusal = actionRefusal(tool, action);
  if (refusal) return `no (\`${refusal.code}\`)`;
  return when ? `yes, ${when}` : 'yes';
}

/** The differences column: the arguments the host takes and refuses, hosted-only ones, and the notes. */
function differences(tool: string, action: string): string {
  const refusal = actionRefusal(tool, action);
  if (refusal) return refusal.message;
  const parts: string[] = [];
  const args = hostedArgsOf(tool, action);
  const local = new Set(Object.keys((TOOL_SCHEMAS as Record<string, { properties: Record<string, unknown> }>)[tool]?.properties ?? {}));
  const refusals = (Object.values(HOSTED_REFUSALS) as HostedRefusal[]).filter((r) => r.tool === tool && r.arg !== undefined && r.action.split(', ').includes(action));
  const refusedArgs = new Set(refusals.flatMap((r) => r.arg!.split(', ')));
  if (args) {
    const plain = args.plain.filter((name) => !refusedArgs.has(name));
    const withUrl = args.withUrl?.filter((name) => !refusedArgs.has(name));
    parts.push(withUrl ? `Takes ${code(plain)} without \`url\`; ${code(withUrl)} with \`url\`.` : `Takes ${code(plain)}.`);
    const extra = [...new Set([...plain, ...(withUrl ?? [])].filter((name) => !local.has(name)))];
    if (extra.length && TOOL_SCHEMAS[tool as ToolName]) parts.push(`Not in the local schema: ${code(extra)}.`);
  }
  for (const r of refusals) {
    const where = r.where?.[action];
    parts.push(`Refuses ${code(r.arg!.split(', '))} (\`${r.code}\`)${where ? ` ${where}` : ''}.`);
  }
  const note = HOSTED_NOTES[`${tool} ${action}`];
  if (note) parts.push(note);
  return parts.join(' ');
}

/** What the local daemon does with what the host refuses. */
function localOf(refusal: HostedRefusal): string {
  if (refusal.local) return refusal.local;
  const too = refusal.localToo?.split(', ') ?? [];
  if (!too.length) return 'takes it';
  const taken = refusal.arg!.split(', ').filter((name) => !too.includes(name));
  return taken.length ? `takes only ${code(taken)}` : 'does not take it either';
}

/** A refusal's `where` in the refusals table; one shared by several actions names the action it is about. */
function whereOf(refusal: HostedRefusal): string {
  return Object.entries(refusal.where ?? {}).map(([action, where]) => (refusal.action === action ? ` ${where}` : ` (in \`${action}\`: ${where})`)).join('');
}

/** The `page` type's action rows: the frame host's visible actions, on this computer and hosted. */
function pageActionRows(): string[][] {
  const visible = (actions: typeof frameActions): string[] => Object.keys(actions).filter((name) => !actions[name]!.hidden);
  const local = visible(localFrameActions);
  const hosted = [...visible(frameActions), SNAPSHOT_PAGE_ACTION.name];
  return [...new Set([...local, ...hosted])].map((name) => {
    const isSnapshot = name === SNAPSHOT_PAGE_ACTION.name;
    const hostedText = !hosted.includes(name) ? 'no' : isSnapshot ? 'yes, differs' : 'yes';
    const diff = isSnapshot ? `Local: ${localFrameActions[name]!.title}. Hosted: ${SNAPSHOT_PAGE_ACTION.title}; returns \`page_url\`, \`expires_at\` and \`read_only\`, no image.` : '';
    return [`\`${name}\``, local.includes(name) ? 'yes' : 'no', hostedText, diff];
  });
}

/** The matrix as Markdown: deterministic, `\n` line ends, ending in one newline. */
export function renderActionMatrix(): string {
  const local = toolsOf(TOOL_DEFINITIONS as unknown as ReadonlyArray<Record<string, unknown>>);
  const hosted = hostedTools();
  const names = [...new Set([...local.map((t) => t.name), ...Object.keys(LOCAL_CONDITIONAL_TOOLS), ...hosted.tools.map((t) => t.name)])];

  const toolRows = names.map((name) => {
    const isLocal = local.some((t) => t.name === name);
    const localCell = isLocal ? 'yes' : LOCAL_CONDITIONAL_TOOLS[name] ? `yes, ${LOCAL_CONDITIONAL_TOOLS[name]}` : 'no';
    const isHosted = hosted.tools.some((t) => t.name === name);
    const when = hosted.when.get(name);
    return [`\`${name}\``, localCell, isHosted ? (when ? `yes, ${when}` : 'yes') : 'no'];
  });

  const actionRows: string[][] = [];
  for (const tool of local) {
    const hostedTool = hosted.tools.find((t) => t.name === tool.name);
    const actions = [...new Set([...tool.actions, ...(hostedTool?.actions ?? [])])];
    for (const action of actions) {
      const isLocal = tool.actions.includes(action);
      const listed = !!hostedTool?.actions.includes(action);
      const localRefusal = isLocal ? undefined : localActionRefusal(tool.name, action);
      actionRows.push([`\`${tool.name}\``, `\`${action}\``, isLocal ? 'yes' : localRefusal ? `no (\`${localRefusal.code}\`)` : 'no', hostedCell(tool.name, action, listed, hosted.when.get(`${tool.name} ${action}`)), differences(tool.name, action)]);
    }
  }

  const typeNames = Object.keys(TYPES) as TypeName[];
  const typeActions = new Map<string, { local: TypeName[]; hosted: TypeName[]; title: string }>();
  for (const type of typeNames) {
    for (const action of actionsOfType(type)) {
      const entry = typeActions.get(action.name) ?? { local: [], hosted: [], title: action.title };
      entry.local.push(type);
      typeActions.set(action.name, entry);
    }
    const offered = [...mcpActionsOf(type).map((a) => a.name), SNAPSHOT_LINK_ACTION.name];
    for (const name of offered) typeActions.get(name)?.hosted.push(type);
  }
  const typeList = (types: readonly TypeName[]): string => (types.length === typeNames.length ? 'all' : code(types));
  const typeRows = [...typeActions.entries()].map(([name, entry]) => {
    const hostedCellText = name === SNAPSHOT_LINK_ACTION.name ? 'yes, differs' : !entry.hosted.length ? `no (\`unsupported\`)` : entry.hosted.length === entry.local.length ? 'yes' : `${typeList(entry.hosted)}`;
    let diff = '';
    if (name === SNAPSHOT_LINK_ACTION.name) diff = `Local: ${entry.title}. Hosted: ${SNAPSHOT_LINK_ACTION.title}; returns \`page_url\`, \`expires_at\` and \`read_only\`, no image. ${SNAPSHOT_BOARD_NOTE}`;
    else if (LINK_REFUSED_ACTIONS.has(name)) diff = `\`${name} is not available on a hosted server.\``;
    return [`\`${name}\``, typeList(entry.local), hostedCellText, diff];
  });

  const localRefusalRows = (Object.values(LOCAL_REFUSALS) as LocalRefusal[]).map((r) => [`\`${r.tool}\``, code(r.action.split(', ')), r.arg ? code(r.arg.split(', ')) : '(the action)', `\`${r.code}\``, r.message, r.fix]);
  const refusalRows = (Object.values(HOSTED_REFUSALS) as HostedRefusal[]).map((r) => [`\`${r.tool}\``, code(r.action.split(', ')), r.arg ? `${code(r.arg.split(', '))}${whereOf(r)}` : '(the action)', localOf(r), `\`${r.code}\``, r.message]);

  return [
    '<!-- Generated by scripts/build-action-matrix.mjs from packages/host/src/node/action-matrix.ts. Do not edit: run `node scripts/build-action-matrix.mjs`. -->',
    '',
    '# Agent tools and actions: local and hosted',
    '',
    'Which agent tools and actions the local daemon and a hosted server (`packages/host`, remote MCP) offer, and what',
    'differs on the hosted one. "Local" is the daemon on the person\'s computer: its MCP server, the Harness API\'s',
    '`tools.call` and the `open-artifacts` command line all run the same tools, so the command line is the local column.',
    'What only a hosted server has, the daemon refuses with `unsupported` and the way on this computer (see "Refused',
    'locally").',
    'This file is generated from the tool definitions in code; `packages/host/test/action-matrix.test.ts` fails when it',
    'is stale.',
    '',
    '## Tools',
    '',
    ...table(['Tool', 'Local', 'Hosted'], toolRows),
    '',
    '## Tool actions',
    '',
    `The three tools every server has. The others (${code(names.filter((name) => !local.some((t) => t.name === name)))}) are not`,
    'broken down here; their own descriptions list what they take.',
    '',
    ...table(['Tool', 'Action', 'Local', 'Hosted', 'What differs on hosted'], actionRows),
    '',
    '## Type actions (`Artifact call`)',
    '',
    `By the type server's list for each built-in type (${code(typeNames)}). The \`page\` type's actions come from the`,
    'frame host: see "Page actions". Reserved actions (`open-artifacts.*`) are never called directly.',
    '',
    ...table(['Action', 'Types (local)', 'Hosted', 'What differs on hosted'], typeRows),
    '',
    '## Page actions (`Artifact call` on a `page`)',
    '',
    "The frame host's actions. The Hosted column is for a server that runs pages; reserved actions are left out.",
    '',
    ...table(['Action', 'Local', 'Hosted', 'What differs on hosted'], pageActionRows()),
    '',
    '## Refused on hosted',
    '',
    'The host answers these with an error.',
    '',
    ...table(['Tool', 'Action', 'Argument', 'Local', 'Error on hosted', 'Message'], refusalRows),
    '',
    '## Refused locally',
    '',
    'Hosted-only actions, and hosted-only arguments the daemon would otherwise leave unread, which it answers with an',
    'error before anything runs, through MCP, `tools.call` and the command line alike (`open-artifacts artifact` exits',
    '1). A hosted server takes all of them.',
    '',
    ...table(['Tool', 'Action', 'Argument', 'Error locally', 'Message', 'Fix'], localRefusalRows),
    '',
  ].join('\n');
}
