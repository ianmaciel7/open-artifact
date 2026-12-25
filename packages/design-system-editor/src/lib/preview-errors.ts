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

/** A preview frame's document: the id its error script reports with, and its `srcdoc`. */
export interface PreviewDocument {
  id: string;
  srcDoc: string;
}

/** What a preview frame's document is made from. */
export interface PreviewDocumentInputs {
  /** The markup, or null while the card is not near or has none. */
  preview: string | null;
  /** The card's width: at 0 the frame is not in the page. */
  width: number;
  component: string;
  head: string;
}

/**
 * The documents a static preview frame loads, one generation each. The
 * frame is only in the page while the card has a width, so a card that
 * drops to width 0 has no document (its error goes with it), and the frame
 * mounted when it is wide again loads a new one. A resize that keeps a
 * width keeps the document, and so the frame does not reload.
 */
export class PreviewDocuments {
  private generation = 0;
  private last: { preview: string | null; mounted: boolean; component: string; head: string; doc: PreviewDocument | null } | null = null;

  private readonly frameId: string;
  private readonly build: (component: string, preview: string, head: string, id: string) => string;

  constructor(frameId: string, build: (component: string, preview: string, head: string, id: string) => string) {
    this.frameId = frameId;
    this.build = build;
  }

  /** The document for these inputs: the same object while they mean the same document. */
  current({ preview, width, component, head }: PreviewDocumentInputs): PreviewDocument | null {
    const mounted = preview !== null && width > 0;
    const last = this.last;
    if (last && last.preview === preview && last.mounted === mounted && last.component === component && last.head === head) return last.doc;
    let doc: PreviewDocument | null = null;
    if (mounted) {
      const id = previewDocumentId(this.frameId, ++this.generation);
      doc = { id, srcDoc: this.build(component, preview, head, id) };
    }
    this.last = { preview, mounted, component, head, doc };
    return doc;
  }
}
