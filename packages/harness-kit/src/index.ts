/**
 * `@openartifactsai/harness-kit`: how an agent app connects to Open Artifacts.
 *
 * `createHarness` is the whole adapter for most apps: it finds or starts the daemon, keeps the Harness API
 * connection, hands messages to sessions and pages to the app's UI. `HarnessClient` is the connection under it, for an
 * app that wants the calls themselves; `ensureDaemon`, `readDaemon` and `api` find the daemon and call its Library API.
 *
 * Entry points: `.` (this file), `./testing` (a fake daemon for an adapter's tests), `./embed` (browser code that
 * puts a Shell page or the home page into the app's own UI: `embedArtifact`, `embedLibrary`) and `./legacy` (the
 * names before 0.23 that are still read: `adoptLegacyEnv`, `resolveHome`; also exported here).
 */

export { api, daemonHealth, daemonStartPlan, defaultDaemonBin, ensureDaemon, isOlderVersion, openArtifactsHome, processIsAlive, readDaemon, restartDaemon, startDaemonProcess, stopDaemon, type ApiOptions, type DaemonExitSource, type DaemonSpawn, type DaemonStart, type DaemonStartPlan, type EnsureDaemonOptions, type RestartDaemonOptions, type RestartDaemonResult, type StopDaemonOptions } from './daemon.ts';
export {
  LEGACY_PROTOCOLS,
  LEGACY_RUNTIME,
  LEGACY_RUNTIME_VARIABLES,
  RUNTIME_ENTRY,
  compareVersions,
  isPrerelease,
  missingRuntimes,
  packageProtocols,
  parseVersion,
  protocolRangeOf,
  rangesMeet,
  rankRuntimes,
  readRuntimePin,
  readRuntimesFile,
  runtimeCandidates,
  runtimeEnv,
  runtimeInfo,
  runtimesFileOf,
  satisfies,
  selectRuntime,
  sharedRuntimes,
  sharedRuntimesOf,
  validRange,
  type OwnRuntime,
  type RuntimeCandidate,
  type RuntimeRecord,
  type RuntimesFile,
} from './runtimes.ts';
export {
  DEFAULT_HOME,
  DEFAULT_HOME_WORKSPACE,
  ENV_PREFIX,
  LEGACY_ENV_PREFIX,
  LEGACY_HOME,
  LEGACY_HOME_WORKSPACE,
  adoptLegacyEnv,
  defaultHomeWorkspace,
  envValue,
  expandUserHome,
  homeFromEnv,
  legacyEnvName,
  resolveHome,
  resolveHomeDetail,
  withLegacyEnv,
  type HomeChoice,
  type HomeResolution,
  type ResolveHomeOptions,
} from './legacy.ts';
export { HarnessClient, NO_REPLY, type ClientCallHandlers, type HarnessClientOptions, type HarnessConnectionState, type HelloExtras } from './client.ts';
export {
  KIT,
  SAMPLE_REFUSAL_CODES,
  createHarness,
  ownsCall,
  type ArtifactChange,
  type ArtifactReport,
  type Harness,
  type HarnessArtifact,
  type HarnessDaemonCalls,
  type HarnessDaemonPeer,
  type HarnessDaemonStopResult,
  type HarnessOptions,
  type HarnessRuntimeCalls,
  type OpenRequest,
  type SampleOptions,
  type SampleRound,
  type SampleRoundResult,
  type SampleRunContext,
  type WakeAnswer,
} from './harness.ts';
/** The shapes of `sample.create` (a page's model round answered by the app's own model). */
export type { AdapterSampleCaps, HarnessSampleCancel, HarnessSampleCreateParams, HarnessSampleCreateResult, HarnessSampleDelta, SampleRoundStop, SampleTokenUsage, SampleToolCall, SampleToolSpec, SampleTurn } from '@openartifactsai/protocol';
export type { RuntimeStatus, RuntimeUpdateResult } from '@openartifactsai/protocol';
export { MCP_REFUSAL_CODES, type McpCallContext, type McpOptions } from './mcp.ts';
export type { HarnessMcpCallToolParams, HarnessMcpListToolsParams, HarnessMcpListToolsResult, HarnessMcpServer, PageMcpToolResult } from '@openartifactsai/protocol';
/** The shapes of `session.start` and `session.models` (a new session of the app, and the models it can run on). */
export type { SessionModelChoice, SessionModelEffort, SessionModelsResult, SessionStartParams, SessionStartResult } from '@openartifactsai/protocol';
/** A wake's structured copy: `source.requests[]` carry `userText` and `selectionSnapshot` (`wake.request.parts`). */
export type { SelectionSnapshot, SelectionSnapshotItem, WakeSource, WakeSourceRequest } from '@openartifactsai/protocol';
export { remoteGate, remotePolicyOf, type AllowRemote, type RemotePage, type RemotePagePolicy, type RemotePageRequest } from './embed/remote.ts';
export { CONTEXT_HEADER, MAX_CONTEXT_CHARS, contextBlock, readContext, type ArtifactContext } from './context.ts';
export { commands, installSkill, keepSkillInstalled, localSkill, renderSkill, type InstallSkillOptions, type InstallSkillResult } from './skill.ts';
