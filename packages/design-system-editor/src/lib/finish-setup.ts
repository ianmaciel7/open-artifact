/**
 * "Finish setting up" (#64): the request can't be undone, so one confirmation sends it once.
 *
 * The shared ConfirmDialog calls `onConfirm()` and closes at once, before the agent answers. The guard here is
 * taken synchronously when Confirm is pressed and held until the answer: meanwhile the dialog does not reopen and
 * another Confirm sends nothing. A failed send clears it, so the owner can try again, through a new confirmation
 * only. Who may ask is checked again at the moment of the confirmation, not only when the dialog opened.
 */

/** What the read-only bar shows: the dialog, and the trigger's state. */
export interface ConfirmationState {
  open: boolean;
  /** From the confirmation until the agent's answer. */
  pending: boolean;
  /** The request went to the agent: the bar says so, and it is not sent again. */
  sent: boolean;
}

/** How a press of Confirm ended. */
export type ConfirmOutcome = 'sent' | 'failed' | 'pending' | 'already-sent' | 'closed' | 'not-allowed';

export interface FinishSetupConfirmation {
  readonly state: ConfirmationState;
  /** Opens the dialog; refused (false) while a request is pending, once it was sent, or when the viewer may not ask. */
  open(): boolean;
  /** Cancel, Escape, or the dialog closing after Confirm: sends nothing. */
  close(): void;
  /** Confirm: sends only from an open dialog, with no request pending or sent, when the viewer may still ask. */
  confirm(): Promise<ConfirmOutcome>;
}

export function finishSetupConfirmation(options: {
  /** Whether the viewer may ask for it now (see {@link finishSetupAllowed}). */
  allowed(): boolean;
  /** Sends the prepared request; `null` or `status: "failed"` means it did not reach the agent. */
  send(): Promise<{ status: string } | null>;
  onChange?(state: ConfirmationState): void;
}): FinishSetupConfirmation {
  let state: ConfirmationState = { open: false, pending: false, sent: false };
  const set = (next: Partial<ConfirmationState>): void => {
    state = { ...state, ...next };
    options.onChange?.(state);
  };
  return {
    get state() {
      return state;
    },
    open() {
      if (state.pending || state.sent || !options.allowed()) return false;
      if (!state.open) set({ open: true });
      return true;
    },
    close() {
      if (state.open) set({ open: false });
    },
    async confirm() {
      // Checked and taken before anything awaits: a second press in the same tick finds the guard held.
      if (state.sent) return 'already-sent';
      if (state.pending) return 'pending';
      if (!state.open) return 'closed';
      if (!options.allowed()) {
        set({ open: false });
        return 'not-allowed';
      }
      set({ open: false, pending: true });
      let delivered = false;
      try {
        const result = await options.send();
        delivered = Boolean(result && result.status !== 'failed');
      } catch {
        delivered = false;
      }
      set({ pending: false, sent: delivered });
      return delivered ? 'sent' : 'failed';
    },
  };
}

/**
 * Whether the viewer may ask for it: the owner, with an agent connected, on a system whose editing is turned off
 * (not synced from code, not a version of the history), who has not lost edit access since the page opened.
 */
export function finishSetupAllowed(input: {
  readOnly: boolean;
  readOnlyReason: 'off' | 'code' | 'index' | 'newer' | null;
  previewing: boolean;
  isOwner: boolean;
  hasAgent: boolean;
  canEdit: boolean;
}): boolean {
  return input.readOnly && input.readOnlyReason === 'off' && !input.previewing && input.isOwner && input.hasAgent && input.canEdit;
}
