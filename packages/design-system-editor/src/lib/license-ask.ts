/**
 * The question a font upload asks before it takes in a font whose licence
 * cannot be read (a WOFF2 file), issue #34, the owner's decision of 24/12:
 * the font is added only once the person confirms its licence, and its
 * licence stays "unknown".
 *
 * `uploadFonts` (services/edit.ts) awaits {@link LicenseAsk.ask}; the page's
 * one `FontLicenseDialog` shows the question and calls
 * {@link LicenseAsk.answer} with the question's `id`. A question that is
 * closed, replaced by a newer one or never answered counts as "no": nothing
 * is added without a yes. An answer that names another question's id (a late
 * callback of a dialog already replaced) does nothing.
 *
 * Pure: no DOM, loads in `node --test`.
 */

/** A question waiting for the person. */
export interface LicenseQuestion {
  /** This question's own id: an answer applies only to the question it names. */
  id: number;
  /** The file names whose licence cannot be read. */
  names: readonly string[];
}

/** The question and its answer, shared by the upload and the dialog. */
export interface LicenseAsk {
  /** Asks; resolves `true` only when the person confirms. A question still open is answered "no" first. */
  ask(names: readonly string[]): Promise<boolean>;
  /** The person's answer to the question `id` (not the open one, or nothing open: does nothing). */
  answer(id: number, confirmed: boolean): void;
  /** The open question, or `null`. */
  current(): LicenseQuestion | null;
  subscribe(listener: () => void): () => void;
}

export function licenseAsk(): LicenseAsk {
  let open: { question: LicenseQuestion; resolve: (confirmed: boolean) => void } | null = null;
  let next = 1;
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const answer = (id: number, confirmed: boolean): void => {
    const was = open;
    if (!was || was.question.id !== id) return;
    open = null;
    was.resolve(confirmed);
    notify();
  };
  return {
    ask(names) {
      if (open) answer(open.question.id, false);
      return new Promise<boolean>((resolve) => {
        open = { question: { id: next++, names: [...names] }, resolve };
        notify();
      });
    },
    answer,
    current: () => open?.question ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The page's one question. */
export const fontLicenseAsk = licenseAsk();

/** What the dialog says for a question. */
export function licenseQuestionText(names: readonly string[]): { title: string; description: string; confirmLabel: string; cancelLabel: string } {
  const one = names.length === 1;
  return {
    title: one ? `Confirm the licence of ${names[0]}` : `Confirm the licences of ${names.length} fonts`,
    description: [
      one ? 'The licence of this WOFF2 file cannot be read, so it stays marked unknown.' : `The licences of these WOFF2 files cannot be read, so they stay marked unknown: ${names.join(', ')}.`,
      `A design system serves its fonts to every page and export that uses it. Add ${one ? 'it' : 'them'} only if ${one ? 'its licence lets' : 'their licences let'} you use and embed ${one ? 'it' : 'them'} there.`,
    ].join(' '),
    confirmLabel: one ? 'Confirm and add' : `Confirm and add ${names.length}`,
    cancelLabel: one ? 'Don’t add' : 'Don’t add them',
  };
}
