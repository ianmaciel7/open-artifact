/** What the fetch-based sources share: posting a request, reading an error answer, and the options they take. */

import type { TierModels } from '@openartifactsai/protocol';
import { cancelled, errorMessageOf, failureFromStatus, isRedirect, NO_REDIRECT, REDIRECT_MESSAGE, SampleFailure, toSampleFailure } from '../failure.ts';
import type { FetchLike, ProviderDescription } from '../types.ts';

/** The options of a key source (one `models.json` provider entry, with its key read). */
export interface KeySourceOptions {
  /** The endpoint; defaults to the kind's official one. */
  baseUrl?: string;
  /** Absent: the endpoint takes no key (a local server). */
  apiKey?: string;
  models: TierModels;
  /** What lists and messages call it; defaults to the kind's name. */
  label?: string;
  /** Defaults to the global `fetch`. */
  fetch?: FetchLike;
  /** It takes images; default true. */
  images?: boolean;
  /** It runs native tool calls; default true. */
  tools?: boolean;
}

/** The base URL without trailing slashes. */
export function trimBase(url: string): string {
  return url.replace(/\/+$/, '');
}

/** The host name of a URL ('' when it is not one). */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** A key source's {@link ProviderDescription}. */
export function describeKeySource(options: KeySourceOptions, label: string, baseUrl: string): ProviderDescription {
  return {
    label: options.label ?? label,
    host: hostOf(baseUrl),
    tiers: (['quick', 'default', 'complex'] as const).filter((tier) => tier === 'default' || !!options.models[tier]),
    images: options.images !== false,
    tools: options.tools !== false,
    stream: true,
  };
}

/** The fetch to use: the given one, or the global one at call time. */
export function fetchOf(options: KeySourceOptions): FetchLike {
  return options.fetch ?? ((input, init) => fetch(input, init));
}

/**
 * A fetch that never follows a redirect (the key would go along to wherever it points): it is sent with
 * `redirect: 'manual'`, and a redirect answer rejects with `upstream_error` asking for the final address.
 */
export function noRedirectFetch(doFetch: FetchLike, label: string): FetchLike {
  return async (input, init) => {
    const response = await doFetch(input, { ...init, ...NO_REDIRECT });
    if (isRedirect(response)) throw new SampleFailure('upstream_error', `${label} ${REDIRECT_MESSAGE}`, { status: response.status || 302 });
    return response;
  };
}

/**
 * A fetch whose answer reports every chunk of its body as it arrives (`onBytes`). A stream that sends no text for a
 * while (a model thinking, with only `ping` events and the thinking block's own) is alive: this is how a round tells.
 */
export function aliveFetch(doFetch: FetchLike, onBytes: () => void): FetchLike {
  return async (input, init) => {
    const response = await doFetch(input, init);
    if (!response.body) return response;
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          onBytes();
          controller.enqueue(chunk);
        },
      }),
    );
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

/**
 * Posts `body` as JSON. Resolves with an OK response; rejects with the failure an error answer means, `cancelled`
 * once `signal` aborts, `upstream_error` when the endpoint cannot be reached.
 */
export async function postJson(
  doFetch: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  label: string,
): Promise<Response> {
  let response: Response;
  try {
    response = await noRedirectFetch(doFetch, label)(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  } catch (error) {
    if (signal.aborted) throw cancelled();
    if (error instanceof SampleFailure) throw error;
    throw new SampleFailure('upstream_error', `${label} could not be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.ok) return response;
  let text = '';
  try {
    text = await response.text();
  } catch {
    // the body broke too: the status says enough
  }
  throw failureFromStatus(response.status, errorMessageOf(text), label);
}

/** An error thrown while reading a stream: `cancelled` once aborted, else a broken stream. */
export function streamFailure(error: unknown, signal: AbortSignal, label: string): SampleFailure {
  if (signal.aborted) return cancelled();
  if (error instanceof SampleFailure) return error;
  const failure = toSampleFailure(error);
  return new SampleFailure('upstream_error', `${label}: the answer broke off (${failure.message}).`);
}

/** A tool call's arguments as an object (what is not a JSON object reads as `{}`). */
export function parseArguments(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The empty argument schema a tool without `inputSchema` is listed with. */
export const NO_ARGUMENTS = Object.freeze({ type: 'object', properties: {} }) as { type: 'object'; properties: Record<string, never> };
