/**
 * The one-round source interface every model source implements: the three key sources here, and the Harness sources
 * the daemon adds. A source does ONE round; the tool round loop, limits, cache and consent are the gateway's.
 */

import type { ModelEffort, ModelTier, SampleRoundStop, SampleTokenUsage, SampleToolCall, SampleToolSpec, SampleTurn } from '@openartifactsai/protocol';

/** What a source can do, asked without spending anything (`limits()` answers from it). */
export interface ProviderDescription {
  /** What lists and the usage mark call it (`OpenAI`, `Claude Code`). */
  label: string;
  /** The endpoint's host name (empty for a Harness). */
  host: string;
  /** The tiers it has a model for (`default` always). */
  tiers: ModelTier[];
  /** It takes images. */
  images: boolean;
  /**
   * It takes tools and answers native tool calls. A source without them says `false` and nothing more: the gateway
   * emulates page tools over plain text for it (`emulateTools` in `text-tools.ts`), and `limits()` still offers tools.
   */
  tools: boolean;
  /** It streams text as it writes (else one delta with the whole round's text). */
  stream: boolean;
  /** It can answer `modelTier: 'inherit'` with the model the host says the person uses. */
  inherit?: boolean;
}

/**
 * One turn of a round. An assistant turn the gateway added after a tool round carries `native`: that round's
 * {@link RoundResult.native}, which the source replays exactly (thinking blocks, thought signatures, `tool_calls`).
 */
export type Turn = Exclude<SampleTurn, { role: 'assistant' }> | (Extract<SampleTurn, { role: 'assistant' }> & { native?: unknown });

/** One round's request. */
export interface RoundRequest {
  /** The platform framing ({@link framingPrompt}). */
  system: string;
  /** Normalized: user and assistant turns, assistant turns with tool calls, tool results. */
  turns: Turn[];
  model: string;
  /** The page's `options.effort`, else the source's own ({@link ResolvedSource.effort}). */
  effort?: ModelEffort;
  maxOutputTokens: number;
  tools?: SampleToolSpec[];
  /** The last round: tools stay listed (the history refers to them) but the model may not call one. */
  lastRound?: boolean;
}

/** One round's result. */
export interface RoundResult {
  /** This round's text (also streamed through `onDelta`). */
  text: string;
  stop: SampleRoundStop;
  /** With `stop: 'tools'`. */
  toolCalls?: SampleToolCall[];
  /** The model that answered, as the source reports it. */
  model: string;
  usage?: SampleTokenUsage & { estimated?: boolean };
  /** The source's own assistant message, replayed on the next round (see {@link Turn}). */
  native?: unknown;
}

/** A model source. */
export interface ModelProvider {
  describe(): ProviderDescription;
  /**
   * Runs one round. Text is handed to `onDelta` as it arrives; an empty string only says the source is still writing
   * (a wrapper holding text back, a model thinking before it writes), so the round's idle deadline restarts. Rejects with a
   * `SampleFailure` (`cancelled` once `signal` aborts; the in-flight request is aborted with it).
   */
  round(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult>;
}

/** The `fetch` a source uses; tests and hosts may pass their own. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
