/**
 * When a request relayed to the daemon's `/mcp` may be sent again after its answer was lost. The stdio MCP bridge
 * (`open-artifacts mcp`) and the ChatGPT connector send each request once more when the daemon could not be reached,
 * starting one if need be. A tool call is the exception: once it reached the daemon it may have run (made an artifact,
 * posted a comment, sent a message), so when the connection breaks before or during its answer the call is not sent
 * again: the client is told that its result is unknown and that it was not repeated. It is still sent again when it
 * never left (the connection was refused: no daemon listened).
 */

/** A JSON-RPC message (or a batch of them) as the relays see it. */
type Message = { method?: unknown } | Array<{ method?: unknown }> | null | undefined;

/** Whether `message` may be sent to the daemon again after its answer was lost: anything but a tool call. */
export function mayResend(message: Message): boolean {
  const all = Array.isArray(message) ? message : [message];
  return !all.some((one) => one?.method === 'tools/call');
}

/**
 * Error codes of a fetch that made no connection, so its request reached no one: the address refused it or could not
 * be reached. Any other failure (the connection reset or closed, a timeout after it was made) may come after the
 * daemon took the request.
 */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EADDRNOTAVAIL', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

/** Whether a fetch's `error` shows that its request never reached the daemon (see {@link NOT_CONNECTED}). */
export function neverSent(error: unknown): boolean {
  return provedNotConnected(error, new Set());
}

function provedNotConnected(node: unknown, active: Set<object>): boolean {
  if (!node || typeof node !== 'object') return false;
  if (active.has(node)) return false;
  active.add(node);
  try {
    const rec = node as { code?: unknown; cause?: unknown; errors?: unknown };
    const hasRawCode = rec.code !== undefined && rec.code !== null && rec.code !== '';
    const codeKnownNotConnected = typeof rec.code === 'string' && NOT_CONNECTED.has(rec.code);
    if (hasRawCode && !codeKnownNotConnected) return false;

    const hasErrors = Array.isArray(rec.errors);
    const hasCause = rec.cause !== undefined && rec.cause !== null;

    if (hasErrors) {
      const list = rec.errors as unknown[];
      if (!list.length) return false;
      for (let i = 0; i < list.length; i++) {
        if (!(i in list) || !provedNotConnected(list[i], active)) return false;
      }
      return hasCause ? provedNotConnected(rec.cause, active) : true;
    }

    if (hasCause) {
      return provedNotConnected(rec.cause, active);
    }

    return codeKnownNotConnected;
  } finally {
    active.delete(node);
  }
}

/** The answer to a tool call whose connection broke after it was sent: its result is unknown, and it was not repeated. */
export function unknownResult(id: unknown): { jsonrpc: '2.0'; id: unknown; error: { code: -32002; message: string } } {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32002,
      message:
        'The connection to the open-artifacts daemon broke after this tool call was sent: it may have run. It was not sent again. Check what it would have changed (Artifact {action: "list"}, ArtifactComments {action: "read"}) before calling it again.',
    },
  };
}
