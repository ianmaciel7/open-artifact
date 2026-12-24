/**
 * Inline style lent to a page's element while it is drawn. Drawing takes a while (pictures are read), and the page can
 * style the element meanwhile: taking the loan back leaves such a change in place.
 */

/** Runs `lend`, which writes to `element.style`; the returned function takes back what it wrote and nothing else. */
export function lendStyle(element: HTMLElement, lend: () => void): () => void {
  const { style } = element;
  const read = () => new Map(Array.from(style, (name) => [name, [style.getPropertyValue(name), style.getPropertyPriority(name)] as const]));
  const own = element.getAttribute('style');
  lend();
  const lentText = element.getAttribute('style');
  const lent = read();
  return () => {
    const changed = element.getAttribute('style') !== lentText;
    const now = read();
    if (own === null) element.removeAttribute('style');
    else element.setAttribute('style', own);
    if (!changed) return;
    // The element's own style, then what the page did to it since.
    for (const name of lent.keys()) if (!now.has(name)) style.removeProperty(name);
    for (const [name, [value, priority]] of now) {
      const before = lent.get(name);
      if (before?.[0] !== value || before[1] !== priority) style.setProperty(name, value, priority);
    }
  };
}
