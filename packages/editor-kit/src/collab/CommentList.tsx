/**
 * fixed under the bar the comments button is in, at the right edge; every thread newest first, open ones unless
 * "Show resolved" is ticked in its filter menu; "Send all to {agent}" for whoever may send; a click on a row shows the
 * thread where it is (comment mode on, its anchor in view, its card open). Each row is a flat comment card whose
 * Resolve and ⋯ menu (Reopen, Delete thread) show while it is hovered or current.
 *
 * A type whose controller has whole-artifact anchors also gets "Add comment" under the header: a composer in the panel
 * for a comment on the artifact as a whole (no pin, no spot), with the `@` list and "Send to {agent}". Such a thread's
 * row says "Whole artifact", and its card opens beside the panel, or at the top right while the panel is closed.
 *
 * What a type supplies is only its threads and anchors (the controller); the panel is the same everywhere.
 */

import { Menu as BaseMenu } from '@base-ui/react/menu';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { isComposingKey } from '@openartifactsai/ui';
import type { CommentThread } from '@openartifactsai/runtime';
import { Button, CheckboxMark, cn, Icon, MENU_ITEM, Menu, MenuPopup, panelClass, panelVars, RobotGlyph, Tooltip, useCdsRoot, type MenuItemSpec } from './cds/cds.tsx';
import { Actions, Comment, CommentCard, DeleteConfirm, MoreMenu, ResolveAction, useLayerMenu } from './cds/comment-card.tsx';
import { CommentsLayer } from './cds/layer.tsx';
import { commentMarkdown } from './cds/markdown.tsx';
import { sentMentionNames } from './mentions.ts';
import { commentAgo } from './cds/time.ts';
import { WAIT_FOR_STATUS_CHANGE, type ComposeRefusal, type CommentsController } from './comments.ts';
import { CommentComposer, CommentPopover, ThreadCard, type AgentBadge } from './CommentViews.tsx';

/** The panel: 300px, 12px from the right edge and from the bar above it. */
const PANEL_WIDTH = 300;
const PANEL_GAP = 12;
/** The room the open panel takes at the right edge (pins' edge tabs keep clear of it). */
export const ALL_COMMENTS_RIGHT = PANEL_WIDTH + PANEL_GAP * 2;
/** A whole-artifact thread's card, beside the panel. */
const WHOLE_CARD_WIDTH = 330;

/** Why "Add comment" did not open the composer, said under it while the reason holds. */
const COMPOSE_REFUSED: Record<ComposeRefusal, string> = {
  posting: 'Wait until the comment finishes posting.',
  writing: 'Finish or discard the comment you’re writing first.',
  editing: 'Finish or discard the comment you’re editing first.',
};
/** The empty panel's line when it has a composer. */
const EMPTY_WITH_COMPOSER = 'Add a comment on the whole artifact, or press the comment button to comment on a specific spot.';

export interface AllCommentsProps<A> {
  comments: CommentsController<A>;
  agent: AgentBadge;
  /** Where the panel starts, px from the window's top (default 12: under a Shell's bar, the frame's top). */
  top?: number;
  /** What the empty panel says to someone who can comment. */
  hint?: string;
  /** Run the window's full height (down to the same gap from the bottom) rather than fit the threads. */
  fill?: boolean;
  /** The size of the area it is in, where that is not the window (a containing block narrower than it, as a frame's page). */
  viewport?: { width: number; height: number };
}

/**
 * The "All comments" panel, while the comments store says it is open; and the open card of a thread on the whole
 * artifact, which has no pin to open by.
 */
export function AllComments<A>({ comments, agent, top = PANEL_GAP, hint, fill = false, viewport }: AllCommentsProps<A>): ReactNode {
  const available = comments.store((s) => s.available);
  const open = comments.store((s) => s.listOpen);
  const thread = comments.store((s) => (s.active ? s.threads.find((t) => t.id === s.active && t.messages.length > 0 && comments.isWhole(t)) : undefined));
  if (!available || (!open && !thread)) return null;
  return (
    <CommentsLayer mark="data-comments-panel-layer">
      {open ? <Panel comments={comments} agent={agent} top={top} hint={hint} fill={fill} viewport={viewport} /> : null}
      {thread ? <WholeCard comments={comments} agent={agent} thread={thread} top={top} beside={open} area={viewport} /> : null}
    </CommentsLayer>
  );
}

const firstAt = (thread: CommentThread): string => thread.messages[0]?.at ?? '';

function Panel<A>({ comments, agent, top, hint, fill, viewport }: AllCommentsProps<A> & { top: number; fill: boolean }): ReactNode {
  const { dark } = useCdsRoot();
  const threads = comments.store((s) => s.threads);
  const showResolved = comments.store((s) => s.showResolved);
  const on = comments.store((s) => s.on);
  const active = comments.store((s) => s.active);
  const draft = comments.store((s) => s.draft);
  const [refused, setRefused] = useState(false);
  const refusal = comments.store(() => comments.composeRefusal());
  const close = (): void => comments.store.getState().setListOpen(false);
  const all = threads.filter((t) => t.messages.length > 0);
  const whole = comments.wholeArtifact();
  const compose = whole !== null && comments.canComment();
  const composing = compose && draft !== null && comments.isWholeAnchor(draft);
  // The reason is said until it no longer holds.
  if (refused && refusal === null) setRefused(false);
  const startComposing = (): void => setRefused(comments.composeWhole() !== null);
  const shown = all.filter((t) => showResolved || t.status === 'open').sort((a, b) => firstAt(b).localeCompare(firstAt(a)));
  const resolved = all.filter((t) => t.status === 'resolved').length;

  return (
    <section
      aria-label="All comments"
      data-comments-panel=""
      className={cn(panelClass(true), 'fixed flex flex-col text-body text-primary')}
      style={{
        top,
        right: PANEL_GAP,
        width: PANEL_WIDTH,
        maxWidth: `calc(${viewport ? `${viewport.width}px` : '100vw'} - ${PANEL_GAP * 2}px)`,
        [fill ? 'height' : 'maxHeight']: `calc(100dvh - ${top + PANEL_GAP}px)`,
        zIndex: 40,
        // Over a host that lets the pointer through (a frame's comments layer), the panel still takes it.
        pointerEvents: 'auto',
        ...panelVars(dark),
      }}
      onKeyDown={(event) => {
        // A menu's Escape (its popup is a portal, so React bubbles its keys here) closes only the menu.
        const inMenu = event.target instanceof Element && event.target.closest('[data-cds=Menu]');
        if (event.key === 'Escape' && !event.defaultPrevented && !inMenu) {
          event.preventDefault();
          close();
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-xs" style={{ padding: '10px 10px 6px 16px' }}>
        <span className="min-w-0 flex-1 truncate font-medium">All comments</span>
        <FilterMenu showResolved={showResolved} onShowResolved={(next) => comments.store.getState().setShowResolved(next)} />
        <Button variant="ghost" iconOnly aria-label="Close" icon={<Icon name="X" size="sm" />} onClick={close} />
      </div>
      {compose ? (
        composing ? (
          <div
            data-comments-composer=""
            style={{ padding: '0 12px 8px' }}
            onKeyDown={(event) => {
              // Escape closes the composer, not the panel.
              if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
              event.preventDefault();
              comments.store.getState().setDraft(null);
            }}
          >
            <CommentComposer comments={comments} agent={agent} anchor={draft} />
          </div>
        ) : (
          <div className="flex shrink-0 flex-col items-start gap-xs" style={{ padding: '0 12px 8px' }}>
            <Button data-comments-compose="" data-size="sm" variant="secondary" onClick={startComposing}>
              Add comment
            </Button>
            {refused && refusal ? (
              <span role="status" data-comments-compose-refused="" className="text-caption text-secondary">
                {COMPOSE_REFUSED[refusal]}
              </span>
            ) : null}
          </div>
        )
      ) : null}
      <SendAll comments={comments} agent={agent} threads={all} />
      <div className={cn('flex min-h-0 flex-col gap-xs overflow-y-auto [--cds-comment-card-bg:var(--cds-surface-2)]', fill && 'flex-1')} style={{ padding: '0 12px 12px' }}>
        {all.length === 0 ? (
          <div data-comments-empty="" className="flex flex-1 flex-col items-center justify-center gap-xs px-lg text-center" style={{ paddingBlock: 'var(--cds-pad-xl)' }}>
            <span className="text-body font-medium text-secondary">No comments yet</span>
            <span className="text-caption text-muted">
              {compose ? EMPTY_WITH_COMPOSER : comments.canComment() ? (hint ?? 'Press the comment button, then click anywhere on the artifact to add one.') : 'Only people with comment access can add one.'}
            </span>
          </div>
        ) : shown.length === 0 ? (
          <span data-comments-filtered-empty="" className="px-lg text-center text-caption text-muted" style={{ paddingBlock: 'var(--cds-pad-xl)' }}>
            No open comments.
            {resolved > 0 ? (
              <>
                {' '}
                <button type="button" className="cds-text-link cds-text-link-underline inline text-inherit" onClick={() => comments.store.getState().setShowResolved(true)}>
                  {`Show ${resolved} resolved`}
                </button>
              </>
            ) : null}
          </span>
        ) : null}
        {shown.map((thread) => (
          // The current row is the thread whose card is showing (out of comment mode no card shows, but for one on the whole artifact).
          <PanelThread key={thread.id} comments={comments} agent={agent} thread={thread} current={(on || comments.isWhole(thread)) && active === thread.id} />
        ))}
      </div>
    </section>
  );
}

function useWindowSize(): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const resize = (): void => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  return size;
}

/** The open card of a thread on the whole artifact: at the top, just left of the open panel, or at the right edge. */
function WholeCard<A>({ comments, agent, thread, top, beside, area }: { comments: CommentsController<A>; agent: AgentBadge; thread: CommentThread; top: number; beside: boolean; area?: { width: number; height: number } }): ReactNode {
  const win = useWindowSize();
  const viewport = area ?? win;
  const close = (): void => comments.store.getState().setActive(null);
  return (
    <div data-comments-whole-card="" style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 40 }}>
      <CommentPopover
        key={thread.id}
        corner={{ x: viewport.width - (beside ? ALL_COMMENTS_RIGHT : PANEL_GAP) - WHOLE_CARD_WIDTH, y: top }}
        width={WHOLE_CARD_WIDTH}
        viewport={viewport}
        onEscape={close}
      >
        {(maxHeight) => <ThreadCard comments={comments} agent={agent} thread={thread} state="ok" maxHeight={maxHeight} />}
      </CommentPopover>
    </div>
  );
}

function FilterGlyph(): ReactNode {
  return (
    <svg data-cds="Icon" aria-hidden width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" style={{ fontSize: 'calc(1rem * var(--cds-rem-scale,1))' }}>
      <path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3" />
    </svg>
  );
}

function FilterMenu({ showResolved, onShowResolved }: { showResolved: boolean; onShowResolved(on: boolean): void }): ReactNode {
  const [open, setOpen] = useLayerMenu();
  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Tooltip content="Filter" disabled={open}>
        <Menu.Trigger render={<Button variant="ghost" iconOnly tooltip={false} aria-label="Filter" icon={<FilterGlyph />} />} />
      </Tooltip>
      <MenuPopup align="end">
        <BaseMenu.CheckboxItem
          checked={showResolved}
          onCheckedChange={onShowResolved}
          closeOnClick={false}
          className={cn(MENU_ITEM, 'group/cb text-primary data-[highlighted]:bg-fill-ghost-hover')}
        >
          <CheckboxMark />
          <span className="min-w-0 flex-1 truncate">Show resolved</span>
        </BaseMenu.CheckboxItem>
      </MenuPopup>
    </Menu.Root>
  );
}

/**
 * "Send all to {agent}": every open thread with something from a person the agent hasn't been handed.
 * Shown to whoever may send once an open thread has a person's comment; right after a send, with nothing new since, it
 * says so instead of sending again.
 */
function SendAll<A>({ comments, agent, threads }: { comments: CommentsController<A>; agent: AgentBadge; threads: readonly CommentThread[] }): ReactNode {
  const [sending, setSending] = useState(false);
  const [justSent, setJustSent] = useState(false);
  const open = threads.filter((t) => t.status === 'open' && t.messages.some((m) => m.author.kind === 'person'));
  if (!comments.canSendToAgent() || !agent.available || open.length === 0) return null;
  const nothingNew = !open.some((t) => comments.canSendThread(t));
  const reason = nothingNew ? (justSent ? `These comments were just sent to ${agent.name}.` : `${agent.name} has every comment.`) : undefined;
  return (
    <div className="flex shrink-0 flex-col items-end gap-sm" style={{ padding: '0 12px 8px' }}>
      <Tooltip content={reason} side="bottom">
        <Button
          data-comments-send-all=""
          data-size="sm"
          variant="secondary"
          busy={sending}
          aria-disabled={reason !== undefined || sending || undefined}
          className="aria-disabled:opacity-disabled"
          onClick={() => {
            if (reason !== undefined || sending) return;
            setSending(true);
            void comments
              .sendAllToAgent()
              .then(() => setJustSent(true))
              .finally(() => setSending(false));
          }}
        >
          {`Send all to ${agent.name}`}
        </Button>
      </Tooltip>
    </div>
  );
}

/**
 * A thread in the panel: a flat comment card. Its resolve button and ⋯ menu (Reopen, Delete thread) show while the row
 * is hovered or current; the delete confirmation opens in the row. A click elsewhere on it, the replies line included,
 * shows the thread where it is.
 */
function PanelThread<A>({ comments, agent, thread, current }: { comments: CommentsController<A>; agent: AgentBadge; thread: CommentThread; current: boolean }): ReactNode {
  const [confirming, setConfirming] = useState(false);
  const deleting = comments.store((s) => s.writing.includes(`delete:${thread.id}`));
  const change = comments.store((s) => s.statusChange);
  const nameId = useId();
  const first = thread.messages[0]!;
  const replies = thread.messages.length - 1;
  const resolved = thread.status === 'resolved';
  const commenting = comments.canComment();
  const author = first.author.kind === 'agent' ? first.author.name || agent.name : first.author.name || 'Someone';
  const items: MenuItemSpec[] = [
    ...(resolved && commenting ? [{ label: 'Reopen', icon: 'Comment' as const, onSelect: () => void comments.resolve(thread.id, false) }] : []),
    ...(comments.canRemove() ? [{ label: 'Delete thread', icon: 'Trash' as const, variant: 'danger' as const, onSelect: () => setConfirming(true) }] : []),
  ];

  return (
    <CommentCard variant="flat" expanded={false} active={current} labelledBy={nameId} onExpand={() => comments.show(thread)} className="rounded">
      <Comment
        nameId={nameId}
        authorName={author}
        agent={first.author.kind === 'agent'}
        timestamp={
          <>
            {commentAgo(first.at)}
            {resolved && ' · Resolved'}
            {comments.isWhole(thread) ? <span data-comment-whole-artifact=""> · Whole artifact</span> : null}
            {thread.agent ? (
              <span
                role="img"
                aria-label={`Sent to ${agent.name}`}
                className="inline-flex"
                style={{ width: 18, height: 18, marginInlineStart: 4, verticalAlign: 'middle', color: 'var(--cds-fill-brand)' }}
              >
                <RobotGlyph />
              </span>
            ) : null}
          </>
        }
        confirm={
          confirming ? (
            <DeleteConfirm
              busy={deleting}
              onCancel={() => setConfirming(false)}
              onDelete={() => void comments.remove(thread.id)}
            />
          ) : undefined
        }
        actions={
          <Actions placement={current ? 'pinned' : undefined}>
            {commenting ? (
              <ResolveAction resolved={resolved} disabled={change !== null} onResolve={() => void comments.resolve(thread.id, true)} />
            ) : null}
            <MoreMenu
              items={items}
              disabled={change !== null && change.id !== thread.id}
              waitReason={change?.id === thread.id ? WAIT_FOR_STATUS_CHANGE : undefined}
            />
          </Actions>
        }
      >
        <span className="line-clamp-3">{commentMarkdown(first.text, { flat: true, mentions: sentMentionNames(first.to, agent.name) })}</span>
      </Comment>
      {replies > 0 && !confirming ? (
        <button type="button" data-cds-part="replies-toggle" className="self-start text-body font-normal text-accent hover:underline">
          {replies === 1 ? '1 reply' : `${replies} replies`}
        </button>
      ) : null}
    </CommentCard>
  );
}
