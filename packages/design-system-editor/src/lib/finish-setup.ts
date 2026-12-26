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
  /** The host accepted the request; the guard prevents another send. The label distinguishes its outcome. */
  sent: boolean;
  /** Accepted, but queued, prepared or drafted for the person rather than delivered to the agent. */
  acceptedAs?: 'queued' | 'staged' | 'drafted';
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
  /** Sends the prepared request; `null` or `status: "failed"` is treated as a failed send. */
  send(): Promise<{ status: string; drafted?: true } | null>;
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
      let acceptedAs: ConfirmationState['acceptedAs'] = undefined;
      try {
        const result = await options.send();
        delivered = Boolean(result && result.status !== 'failed');
        acceptedAs = result?.status === 'queued' || result?.status === 'staged' ? result.status : result?.status === 'delivered' && result.drafted ? 'drafted' : undefined;
      } catch {
        delivered = false;
      }
      set({ pending: false, sent: delivered, ...(acceptedAs ? { acceptedAs } : {}) });
      return delivered ? 'sent' : 'failed';
    },
  };
}

/** The trigger describes the acceptance result, without claiming a queued or drafted request reached the agent. */
export function finishSetupLabel(state: ConfirmationState): string {
  if (state.pending) return 'Sending…';
  if (!state.sent) return 'Finish setting up';
  return state.acceptedAs === 'queued' ? 'Queued for the agent'
    : state.acceptedAs === 'staged' ? 'Request prepared'
    : state.acceptedAs === 'drafted' ? 'In the conversation: send it there'
    : 'Sent to the agent';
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
