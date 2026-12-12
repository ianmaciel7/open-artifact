/**
 * A model source that writes with a harness's own command line in its non-interactive mode (a profile's
 * `generate`, {@link HarnessGenerate}): the app the person installed and signed in to answers, on their plan, and
 * Open Artifacts never sees a credential.
 *
 * Each round:
 *
 * - renders the conversation into one prompt ({@link renderPrompt}); the platform's instructions go through
 *   `${system}` when the arguments have it, else first in the prompt;
 * - runs the command without a shell, in a new empty temporary folder (removed afterwards), so no project's
 *   instructions, settings or MCP servers come with it, with a small environment ({@link childEnv});
 * - reads its output with the profile's reader (`parsers/`) and hands text on as it is written.
 *
 * How it ends: text (streamed, else the reader's final text) is the answer; an in-band error with no text is that
 * failure (`session_expired` when not signed in, `rate_limited` at a limit, `upstream_error` otherwise); a non-zero
 * exit with no text fails by what the end of standard error says. The page hears only the code and a fixed message
 * ({@link CLI_FAILURE_MESSAGES}); the CLI's own words, its paths and its standard error go into the failure's
 * `detail` (the daemon's log and the usage record, never the page). Exit zero with no text answers
 * empty (the gateway's `empty_completion`). A non-zero exit after text, or the time running out after text, keeps the
 * text, cut short. Token counts are the CLI's when it reports them, else estimated from the characters (`usage`
 * with `estimated: true`, so the usage record says `estimated`).
 */

import { accessSync, constants, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancelled, SampleFailure, type ModelProvider, type ProviderDescription, type RoundRequest, type RoundResult } from '@openartifactsai/model-gateway';
import { MODEL_TIERS, SAMPLE_ROUND_TIMEOUT_MS, type HarnessGenerate, type SampleErrorCode, type SampleWireImage } from '@openartifactsai/protocol';
import { fillEnv, isFile, nudgeProgram } from '../../nudge.ts';
import { buildArgs, effortsOf, takesSystem } from './args.ts';
import { cliError, outputParser, streams, type CliEvent } from './parsers/index.ts';
import { renderPrompt } from './prompt.ts';
import { runCli } from './process.ts';

/** {@link createCliProvider}'s options. */
export interface CliProviderOptions {
  /** What lists and the usage mark call it: the profile's title. */
  label: string;
  /** The round's own time limit, ms (default {@link SAMPLE_ROUND_TIMEOUT_MS}; the gateway has the same one). */
  timeoutMs?: number;
  /** Standard output beyond this many bytes ends the round (default 64 MiB). */
  maxStdoutBytes?: number;
  /** How much of standard error is kept, bytes (default 64 KiB). */
  maxStderrBytes?: number;
  /** How long an ended command has before it is killed, ms (default 2 s). */
  killGraceMs?: number;
  /** Where the temporary folders go (default the system's). */
  tmpRoot?: string;
  /** The environment the child's is picked from (default the daemon's). */
  env?: NodeJS.ProcessEnv;
  /** The home folder `~/` stands for in `command`. */
  home?: string;
}

const MiB = 1024 * 1024;

/**
 * The variables a child gets from the daemon's environment: what a command line needs to find its own sign-in and
 * settings (the home and user, the platform's config, data and temp folders, its own config-folder variable), to
 * find programs (`PATH`, on Windows `PATHEXT` and the system folders), to read text (locale, time zone) and to reach
 * the network the way the person's own terminal does (proxies, extra certificates). Nothing else: no API keys, no
 * agent session markers (`CLAUDECODE`, `CODEX_THREAD_ID`, …), no Open Artifacts variables. A profile's `env` adds more.
 */
export const CHILD_ENV = [
  'HOME', 'USER', 'LOGNAME', 'PATH', 'SHELL', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ', 'TMPDIR', 'TEMP', 'TMP',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec',
  'PATHEXT', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'all_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME',
] as const;

/** The child's environment: {@link CHILD_ENV} from `from`, `NO_COLOR`, then the profile's `env` (a variable it names that is unset leaves that one out). */
export function childEnv(generate: HarnessGenerate, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of CHILD_ENV) {
    const value = from[name];
    if (value !== undefined) env[name] = value;
  }
  env.NO_COLOR = '1';
  for (const [name, template] of Object.entries(generate.env ?? {})) {
    const value = fillEnv(template);
    if (value !== null) env[name] = value;
  }
  return env;
}

/** The program `generate` runs and the arguments before its own, or `null` when none of `command` is found. */
export function cliProgram(generate: HarnessGenerate, options: { home?: string; path?: string; platform?: NodeJS.Platform } = {}): { command: string; args: string[] } | null {
  const found = nudgeProgram(generate.command, options.home ?? homedir(), {
    ...(options.path !== undefined ? { path: options.path } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
  });
  if (!found || !isFile(found.command)) return null;
  if ((options.platform ?? process.platform) !== 'win32') {
    try {
      accessSync(found.command, constants.X_OK);
    } catch {
      return null;
    }
  }
  return found;
}

/** What {@link cliAvailable} answers. */
export interface CliAvailability {
  available: boolean;
  reason?: string;
  /** The program that would run. */
  path?: string;
}

/** How long {@link cliAvailable} keeps an answer, ms. */
export const CLI_AVAILABLE_CACHE_MS = 10_000;
const availability = new Map<string, { at: number; answer: CliAvailability }>();

/** Whether `generate`'s command resolves to an existing executable (kept for {@link CLI_AVAILABLE_CACHE_MS}). */
export async function cliAvailable(generate: HarnessGenerate, options: { home?: string; path?: string; now?: () => number } = {}): Promise<CliAvailability> {
  const now = (options.now ?? Date.now)();
  const key = JSON.stringify([generate.command, options.home ?? '', options.path ?? process.env.PATH ?? '']);
  const kept = availability.get(key);
  if (kept && now - kept.at < CLI_AVAILABLE_CACHE_MS) return kept.answer;
  const program = cliProgram(generate, options);
  const names = (typeof generate.command === 'string' ? [generate.command] : generate.command).map((item) => (Array.isArray(item) ? item[0] : item)).filter((name) => !/\$\{env:/.test(name ?? ''));
  const answer: CliAvailability = program
    ? { available: true, path: program.command }
    : { available: false, reason: `Its command line was not found (${names.join(', ') || 'no command'}).` };
  availability.set(key, { at: now, answer });
  return answer;
}

/** Longest prompt passed as one argument, in bytes: Linux caps one argument at 128 KiB, Windows a whole command line at 32K characters. */
function argLimit(platform: NodeJS.Platform): number {
  return platform === 'win32' ? 30_000 : platform === 'linux' ? 128 * 1024 - 1 : 512 * 1024;
}

/** A model name a command line takes as a value: no control characters, never one an argument parser takes for an option. */
const SAFE_MODEL = /^[^\s\x00-\x1f\x7f-][^\x00-\x1f\x7f]{0,127}$/;

/** About four characters a token: the estimate when the command line reports no counts. */
const estimate = (text: string): number => Math.ceil(text.length / 4);

/** What a page is told when a command line fails, by code: fixed words, never the command line's own. */
export const CLI_FAILURE_MESSAGES: Partial<Record<SampleErrorCode, string>> = {
  session_expired: 'is not signed in. Sign in to it on this computer, then try again.',
  rate_limited: 'reached a limit of its plan. Try again later.',
  prompt_too_large: 'could not take a prompt this long.',
  invalid_request: 'refused the request.',
  upstream_error: 'failed to answer.',
};

/** A command line's failure as the page hears it: the code and fixed words; what it said goes to `detail`. */
function cliFailure(label: string, code: SampleErrorCode, detail: string, extra: { modelNotFound?: boolean } = {}): SampleFailure {
  const words = CLI_FAILURE_MESSAGES[code] ?? CLI_FAILURE_MESSAGES.upstream_error!;
  return new SampleFailure(code, `${label} ${words}`, { ...(detail ? { detail } : {}), ...extra });
}

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** The last lines of standard error, without terminal escapes, at most 600 characters. */
export function stderrTail(stderr: string): string {
  // eslint-disable-next-line no-control-regex
  const lines = stderr.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const tail = lines.slice(-8).join(' ');
  return tail.length > 600 ? `…${tail.slice(-599)}` : tail;
}

export function createCliProvider(profileName: string, generate: HarnessGenerate, options: CliProviderOptions): ModelProvider {
  const label = options.label || profileName;
  const systemArg = takesSystem(generate.args);
  const efforts: readonly string[] = effortsOf(generate);
  return {
    describe(): ProviderDescription {
      return {
        label,
        host: '',
        tiers: MODEL_TIERS.filter((tier) => tier === 'default' || !!generate.models?.[tier]),
        images: generate.images === true,
        tools: false,
        stream: streams(generate.output),
      };
    },

    async round(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
      if (signal.aborted) throw cancelled();
      const images: SampleWireImage[] = request.turns.flatMap((turn) => (turn.role === 'user' ? (turn.images ?? []) : []));
      if (images.length && generate.images !== true) throw new SampleFailure('images_unavailable', `${label} does not take images.`);
      const prompt = renderPrompt(request.turns, systemArg ? undefined : request.system);
      if (generate.input === 'arg' && Buffer.byteLength(prompt) > argLimit(process.platform)) {
        throw new SampleFailure('prompt_too_large', `${label}: the prompt is too long for its command line.`);
      }
      const program = cliProgram(generate, options.home ? { home: options.home } : {});
      if (!program) throw new SampleFailure('upstream_error', `${label}: its command line was not found on this computer.`);
      const dir = realpathSync(mkdtempSync(join(options.tmpRoot ?? tmpdir(), 'open-artifacts-cli-')));
      try {
        const files = images.map((image, index) => {
          const file = join(dir, `image-${index + 1}.${EXTENSIONS[image.mediaType] ?? 'img'}`);
          writeFileSync(file, Buffer.from(image.data, 'base64'));
          return file;
        });
        const model = request.model && SAFE_MODEL.test(request.model) ? request.model : undefined;
        // Only a level its profile lists reaches the command line's arguments (a page's text never does).
        const effort = request.effort && efforts.includes(request.effort) ? request.effort : undefined;
        const args = [
          ...program.args,
          ...buildArgs(generate.args, { system: request.system, prompt, ...(model ? { model } : {}), ...(effort ? { effort } : {}), images: files }),
        ];
        const parser = outputParser(generate.output);
        let streamed = '';
        let final = '';
        let reportedModel: string | undefined;
        let usage: { input: number; output: number } | undefined;
        let stop: 'length' | 'refusal' | undefined;
        let error: (CliEvent & { type: 'error' }) | undefined;
        const take = (events: CliEvent[]): void => {
          for (const event of events) {
            if (event.type === 'delta') {
              streamed += event.text;
              onDelta(event.text);
            } else if (event.type === 'final') final = event.text;
            else if (event.type === 'model') reportedModel = event.model;
            else if (event.type === 'usage') usage = { input: event.input, output: event.output };
            else if (event.type === 'stop') stop = event.stop;
            else error = event;
          }
        };
        const maxStdoutBytes = options.maxStdoutBytes ?? 64 * MiB;
        const outcome = await runCli({
          command: program.command,
          args,
          ...(generate.input === 'stdin' ? { input: prompt } : {}),
          cwd: dir,
          env: childEnv(generate, options.env),
          signal,
          timeoutMs: options.timeoutMs ?? SAMPLE_ROUND_TIMEOUT_MS,
          maxStdoutBytes,
          maxStderrBytes: options.maxStderrBytes ?? 64 * 1024,
          killGraceMs: options.killGraceMs ?? 2_000,
          onStdout: (chunk) => {
            const before = streamed.length;
            take(parser.push(chunk));
            // Output without text yet (thinking, events): it is still writing.
            if (streamed.length === before) onDelta('');
          },
        });
        take(parser.end());
        const text = streamed || final;
        if (outcome.reason === 'aborted' || signal.aborted) throw cancelled(text || undefined);
        if (outcome.reason === 'spawn_error') throw new SampleFailure('upstream_error', `${label}: its command line could not be started.`, { detail: `${program.command}: ${outcome.error?.message ?? 'unknown error'}` });
        if (outcome.reason === 'overflow') throw new SampleFailure('upstream_error', `${label}: its command line wrote more than ${Math.round(maxStdoutBytes / MiB)} MiB.`, text ? { text } : {});
        if (!text) {
          if (outcome.reason === 'timeout') throw new SampleFailure('upstream_error', `${label}: its command line did not answer in time.`);
          if (error) throw cliFailure(label, error.code, error.message, error.modelNotFound ? { modelNotFound: true } : {});
          if (outcome.code !== 0 || outcome.signal) {
            const tail = stderrTail(outcome.stderr);
            const how = outcome.signal ? `ended by ${outcome.signal}` : `exited with code ${outcome.code}`;
            const said = tail ? cliError(tail) : null;
            throw cliFailure(label, said?.code ?? 'upstream_error', `its command line ${how}${tail ? `: ${tail}` : '.'}`, said?.modelNotFound ? { modelNotFound: true } : {});
          }
        }
        const cut = outcome.reason === 'timeout' || outcome.code !== 0 || !!outcome.signal;
        const result: RoundResult = {
          text,
          stop: stop ?? (cut ? 'length' : 'end'),
          model: reportedModel || model || profileName,
          usage: usage ?? { input: estimate(prompt) + (systemArg ? estimate(request.system) : 0), output: estimate(text), estimated: true },
        };
        return result;
      } finally {
        // Windows can keep a directory handle briefly after a child exits. Retry transient locks,
        // but still report a persistent cleanup failure rather than silently leaving files behind.
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    },
  };
}
