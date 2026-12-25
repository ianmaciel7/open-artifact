/**
 * What the Shell's bar shows, from the boot, the role and the host: one model for every way the Shell is served (the
 * local owner, a type server's own Shell and its guests, a cloud site's roles, a host with its own toolbar) and for
 * the snapshot view ({@link ShellBoot.snapshot}). The bar's controls that draw nothing without data (peers, the save
 * state, the AI mark, History, Dev) are "allowed" here and still hide themselves. Pure, for `node --test`.
 */

import type { ShareCloudView, ShellBoot } from '@openartifactsai/protocol';
import { mayAsk, mayComment, roleOf } from '../lib/cloud.ts';
import { snapshotOf } from './snapshot.ts';

/** The bar's controls, each shown (or allowed) or not. */
export interface BarSlots {
  /** The mark at the left: the cloud site's brand, the snapshot view's home link (an icon), or none. */
  brand: 'site' | 'snapshot' | null;
  /**
   * The title: the artifact menu; the snapshot view's menu (when the snapshot was updated, then the embedding page's
   * rows); or plain text (a type server's own Shell, a snapshot with nothing to put in a menu).
   */
  title: 'menu' | 'snapshot-menu' | 'text';
  /** "Agent is working…", the page's save state, the AI mark. */
  working: boolean;
  saveState: boolean;
  aiBadge: boolean;
  /** The read-only mark always, whatever the page reports (a snapshot); otherwise the save state shows it when the page says so. */
  readOnlyMark: boolean;
  peers: boolean;
  history: boolean;
  share: boolean;
  /** The comments button, and whether it only shows them (a viewer). */
  comments: 'write' | 'read' | null;
  ask: boolean;
  /**
   * The Dev panel's button, beside Share and Ask: allowed here, and drawn only while the page reports a Dev panel for
   * this viewer (`report.dev`: its server says so, for the artifact's owner alone).
   */
  dev: boolean;
  account: boolean;
  close: boolean;
  /** A snapshot view: its main action at the right (drawn when the embedding page set one). */
  snapshot: boolean;
  /** The usage notice under the bar. */
  usageNotice: boolean;
  /** The bar is the docs type's shorter one (`h-10`). */
  short: boolean;
}

/** What decides the bar beyond the boot. */
export interface BarContext {
  /** The embedding host draws its own toolbar (`caps.toolbar`): no Close. */
  hostToolbar: boolean;
  /** The artifact's sharing settings as the share view has them (newer than the boot's). */
  settings?: ShareCloudView['settings'] | undefined;
  /** The embedding page set rows for the snapshot view's title menu (`setSnapshotActions`). */
  snapshotRows?: boolean;
}

/** The bar for a boot. */
export function barSlots(boot: Pick<ShellBoot, 'type' | 'typeServer' | 'cloud' | 'snapshot'>, context: BarContext): BarSlots {
  const short = boot.type === 'docs';
  const snapshot = snapshotOf(boot);
  if (snapshot) {
    return {
      brand: snapshot.brand ? 'snapshot' : null,
      title: snapshot.updatedAt || context.snapshotRows ? 'snapshot-menu' : 'text',
      working: false,
      saveState: false,
      aiBadge: false,
      readOnlyMark: true,
      peers: false,
      history: false,
      share: false,
      comments: null,
      ask: false,
      dev: false,
      account: false,
      close: false,
      snapshot: true,
      usageNotice: false,
      short,
    };
  }
  const standalone = !!boot.typeServer;
  const role = roleOf(boot);
  return {
    brand: boot.cloud?.site?.brand ? 'site' : null,
    title: standalone && !short ? 'text' : 'menu',
    working: true,
    saveState: true,
    aiBadge: true,
    readOnlyMark: false,
    peers: true,
    history: true,
    share: true,
    comments: mayComment(role) ? 'write' : 'read',
    ask: !standalone && mayAsk(role, context.settings ?? boot.cloud?.settings),
    dev: true,
    account: !!boot.cloud,
    close: !(context.hostToolbar || standalone),
    snapshot: false,
    usageNotice: true,
    short,
  };
}
