/**
 * A Claude source through the official SDK (Messages API, streamed).
 *
 * - Effort goes in `output_config.effort`; no extended-thinking budget is ever set.
 * - Tool choice is `auto`, or `none` on the last round.
 * - `stop_reason` is read before the content: `refusal` withdraws the answer, `max_tokens` marks it cut short.
 * - All of a round's tool results go back in one user message.
 * - Every chunk of the stream counts as life (an empty delta): while the model thinks, only pings arrive, no text.
 * - The SDK retries nothing (the gateway decides) and reads no credentials of its own: the key is always passed.
 */

import Anthropic, { APIConnectionError, APIError, APIUserAbortError } from '@anthropic-ai/sdk';
import { DEFAULT_MODEL_BASE_URLS, type SampleToolCall } from '@openartifactsai/protocol';
import { cancelled, errorMessageOf, failureFromStatus, SampleFailure } from '../failure.ts';
import type { FetchLike, ModelProvider, ProviderDescription, RoundRequest, RoundResult } from '../types.ts';
import { aliveFetch, describeKeySource, fetchOf, hostOf, type KeySourceOptions, NO_ARGUMENTS, noRedirectFetch, streamFailure, trimBase } from './http.ts';

type MessageParam = Anthropic.MessageParam;
type ContentBlockParam = Anthropic.ContentBlockParam;
type StreamParams = Anthropic.MessageStreamParams;

type SdkFetch = NonNullable<ConstructorParameters<typeof Anthropic>[0]>['fetch'];
const asSdkFetch = (doFetch: FetchLike): SdkFetch => doFetch as unknown as SdkFetch;

/** What the SDK is given in place of a key for an endpoint that takes none (it would otherwise look for one). */
const NO_KEY = 'none';

export class AnthropicProvider implements ModelProvider {
  readonly #options: KeySourceOptions;
  readonly #base: string;
  readonly #label: string;
  readonly #client: Anthropic;
  readonly #fetch: FetchLike;

  constructor(options: KeySourceOptions) {
    this.#options = options;
    this.#base = trimBase(options.baseUrl ?? DEFAULT_MODEL_BASE_URLS.anthropic);
    this.#label = options.label ?? 'Claude';
    const official = hostOf(this.#base) === 'api.anthropic.com';
    const key = options.apiKey ?? NO_KEY;
    // Never follows a redirect (the key would go along): a redirect fails with a clear message.
    this.#fetch = noRedirectFetch(fetchOf(options), options.label ?? 'Claude');
    this.#client = new Anthropic({
      apiKey: key,
      baseURL: this.#base,
      maxRetries: 0,
      dangerouslyAllowBrowser: true,
      webhookKey: null,
      openTelemetry: false,
      logLevel: 'off',
      // Compatible endpoints commonly read the key from `x-api-key`.
      ...(official || !options.apiKey ? {} : { defaultHeaders: { 'x-api-key': options.apiKey } }),
      fetch: asSdkFetch(this.#fetch),
    });
  }

  describe(): ProviderDescription {
    return describeKeySource(this.#options, this.#label, this.#base);
  }

  /** The request parameters of a round. */
  params(request: RoundRequest): StreamParams {
    const messages: MessageParam[] = [];
    for (const turn of request.turns) {
      if (turn.role === 'user') {
        const content: ContentBlockParam[] = [{ type: 'text', text: turn.content }];
        for (const image of turn.images ?? []) {
          content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType as 'image/png', data: image.data } });
        }
        messages.push({ role: 'user', content: content.length === 1 ? turn.content : content });
      } else if (turn.role === 'assistant') {
        if (Array.isArray(turn.native)) messages.push({ role: 'assistant', content: turn.native as ContentBlockParam[] });
        else {
          const content: ContentBlockParam[] = turn.content ? [{ type: 'text', text: turn.content }] : [];
          for (const call of turn.toolCalls ?? []) content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
          messages.push({ role: 'assistant', content: content.length ? content : turn.content });
        }
      } else {
        messages.push({
          role: 'user',
          content: turn.results.map((result) => ({ type: 'tool_result' as const, tool_use_id: result.id, content: result.content, ...(result.isError ? { is_error: true } : {}) })),
        });
      }
    }
    const params: StreamParams = { model: request.model, max_tokens: request.maxOutputTokens, system: request.system, messages };
    if (request.effort) params.output_config = { effort: request.effort };
    if (request.tools?.length) {
      params.tools = request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: (tool.inputSchema ?? NO_ARGUMENTS) as Anthropic.Tool.InputSchema }));
      params.tool_choice = request.lastRound ? { type: 'none' } : { type: 'auto' };
    }
    return params;
  }

  async round(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
    if (signal.aborted) throw cancelled();
    let text = '';
    let message: Anthropic.Message;
    try {
      // The SDK hides `ping` events, so life is read off the bytes: each chunk restarts the caller's idle timer.
      const client = this.#client.withOptions({ fetch: asSdkFetch(aliveFetch(this.#fetch, () => onDelta(''))) });
      const stream = client.messages.stream(this.params(request), { signal });
      stream.on('text', (delta) => {
        if (!delta) return;
        text += delta;
        onDelta(delta);
      });
      message = await stream.finalMessage();
    } catch (error) {
      throw this.#failure(error, signal);
    }
    const usage = { input: message.usage.input_tokens, output: message.usage.output_tokens };
    const model = message.model || request.model;
    // The stop reason first: a refused or cut answer is decided before its content is read.
    if (message.stop_reason === 'refusal') return { text: '', stop: 'refusal', model, usage };
    if (message.stop_reason === 'model_context_window_exceeded' && !text.trim()) {
      throw new SampleFailure('prompt_too_large', `${this.#label}: the conversation no longer fits the model's context.`);
    }
    const truncated = message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded';
    const calls: SampleToolCall[] = [];
    for (const block of message.content) {
      if (block.type === 'tool_use') calls.push({ id: block.id, name: block.name, input: isRecord(block.input) ? block.input : {} });
    }
    // A source that did not stream text events (a compatible endpoint) still hands over its text blocks.
    if (!text) for (const block of message.content) if (block.type === 'text') text += block.text;
    const stop = truncated ? 'length' : message.stop_reason === 'tool_use' && calls.length ? 'tools' : 'end';
    const result: RoundResult = { text, stop, model, usage };
    if (stop === 'tools') {
      result.toolCalls = calls;
      result.native = message.content;
    }
    return result;
  }

  #failure(error: unknown, signal: AbortSignal): SampleFailure {
    if (signal.aborted || error instanceof APIUserAbortError) return cancelled();
    if (error instanceof SampleFailure) return error;
    // The SDK wraps what its fetch threw (a redirect refused) as a connection error.
    const cause = (error as { cause?: unknown } | null)?.cause;
    if (cause instanceof SampleFailure) return cause;
    if (error instanceof APIError && typeof error.status === 'number') {
      const said = error.apiMessage ?? (error.error ? errorMessageOf(JSON.stringify(error.error)) : '');
      return failureFromStatus(error.status, said, this.#label);
    }
    if (error instanceof APIConnectionError) return new SampleFailure('upstream_error', `${this.#label} could not be reached: ${error.message}`);
    if (error instanceof APIError) return new SampleFailure('upstream_error', `${this.#label}: ${error.apiMessage ?? error.message}`);
    return streamFailure(error, signal, this.#label);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
