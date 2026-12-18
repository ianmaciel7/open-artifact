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
