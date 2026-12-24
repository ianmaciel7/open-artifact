/** Runs inside the preview frame before its component and dependencies load. */
export function reportPreviewErrors(frame: Window, id: string): void {
  const send = (message: unknown): void => {
    frame.parent.postMessage({ openArtifactsPreviewError: String(message).slice(0, 600), id }, '*');
  };
  // Resource errors do not bubble; capture the ones on required project dependencies.
  // The label is fixed by the editor, not an absolute URL, which may contain auth data.
  frame.addEventListener('error', (event: Event) => {
    if (event.target === frame) {
      send((event as ErrorEvent).message || 'Error');
      return;
    }
    const asset = (event.target as Element | null)?.getAttribute?.('data-oa-preview-dependency');
    if (asset) send('Could not load preview dependency: ' + asset);
  }, true);
  frame.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    send(event.reason?.message || event.reason);
  });
}

export function previewErrorScript(id: string): string {
  const safeId = JSON.stringify(id).replace(/</g, '\\u003c');
  return `<script>(${reportPreviewErrors.toString()})(window,${safeId})</script>`;
}

/** The id of a frame's `generation`-th document, so the page can tell one document from the one it replaced. */
export function previewDocumentId(frameId: string, generation: number): string {
  return `${frameId}.${generation}`;
}

/**
 * Which errors a static preview frame shows. Its window stays the same
 * when its `srcdoc` changes, so an error the old document posted just
 * before the swap still arrives from that window: only the current
 * document's id is taken.
 */
export class PreviewErrorGate {
  private id: string | null = null;

  /** The frame now shows document `id`, or none. */
  load(id: string | null): void {
    this.id = id;
  }

  /** A message from the frame's window: its error if the current document sent it, else null. */
  receive(data: unknown): string | null {
    if (!this.id || !data || typeof data !== 'object') return null;
    const message = data as { id?: unknown; openArtifactsPreviewError?: unknown };
    if (message.id !== this.id || typeof message.openArtifactsPreviewError !== 'string') return null;
    return message.openArtifactsPreviewError;
  }
}
