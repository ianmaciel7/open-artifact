/** A file may change while an on-demand request is returning its previous bytes. */
type ListedTextSnapshot = { scope: unknown; hash: string | undefined; loaded: boolean };

/** Read against a stable listing entry without writing or loading any other file. */
export async function readListedText(
  snapshot: () => ListedTextSnapshot,
  readText: () => Promise<string>,
  accept?: (result: { text: string; hash: string }) => void,
): Promise<{ text: string; hash: string } | undefined> {
  const { scope } = snapshot();
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = snapshot();
    if (before.scope !== scope || before.loaded || !before.hash) return;
    const { hash } = before;
    const afterRead = (): ListedTextSnapshot | undefined => {
      const after = snapshot();
      return after.scope === scope && !after.loaded && after.hash ? after : undefined;
    };
    let text: string;
    try {
      text = await readText();
    } catch (error) {
      const after = afterRead();
      if (!after) return;
      if (after.hash !== hash) continue;
      throw error;
    }
    const after = afterRead();
    if (!after) return;
    if (after.hash === hash) {
      const result = { text, hash };
      // Acknowledging here keeps the version check and the store update in the same turn.
      accept?.(result);
      return result;
    }
  }
  throw new Error('The file changed during the read. Reopen it to retry.');
}
