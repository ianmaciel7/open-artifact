/**
 * Settings → Sharing: the sites artifacts can be shared to, in the daemon's fixed order (this network, the built-in
 * site, the added ones), each with what it offers, who this computer is signed in as there, how many artifacts are
 * shared there, its switch and a menu (sign in or out, make default, remove); adding a site by its address; and below
 * the list the default site, automatic sharing and sharing to the web as a whole. Every change is one of the daemon's
 * `sites.*` routes (`SITES_ROUTES`), which refuse a caller inside an agent's session: sharing stays the person's click.
 */
import { LOCAL_SITE, type SiteProbe, type SiteSignInResult, type SiteSignInStart, type SitesView, type SiteView, type SyncMode } from '@openartifactsai/protocol';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { Menu } from '../components/Menu.tsx';
import type { Translate } from '../i18n.ts';
import { errorCode } from '../library/routes.ts';
import { Icon, ICON } from '../look.tsx';
import { usePage } from '../store.ts';
import { since } from '../time.ts';
import {
  accountLines,
  autoShareOf,
  defaultChoices,
  mayAskPlainHttp,
  offByPreset,
  offersNone,
  removeTurnsAutoOff,
  secondSignIn,
  siteAddressOf,
  siteHost,
  signInHost,
  siteOffers,
  syncWords,
  turnOffPlan,
  type TurnOffPlan,
} from './logic/sharing.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSelect, SettingsSwitch } from './primitives.tsx';
import { errorText, Loading, Tag, useSettings } from './shared.tsx';

/** How long one `sites.add.wait` waits, ms (the daemon waits at most a minute). */
const WAIT_MS = 15_000;

/** A device approval under way, as the row (or the add dialog) shows it; `sync`: the way it signs in for, when it says. */
export type SignIn = Pick<SiteSignInStart, 'site' | 'user_code' | 'verification_uri' | 'verification_uri_complete'> & { opened: boolean; sync?: SyncMode };

/** `sites.settings` with `stopShares` answers what it stopped and what it could not. */
type SettingsAnswer = SitesView & { stopped?: string[]; failed?: { id: string; message: string }[] };

const isView = (value: unknown): value is SitesView => !!value && typeof value === 'object' && Array.isArray((value as SitesView).sites);

/**
 * Waits for a device approval to end: `done`, or a throw (refused, ran out, cancelled). `alive()` going false stops the
 * waiting here (the daemon keeps waiting until it is cancelled or runs out).
 */
export async function waitForApproval(call: <T>(route: 'sites.add.wait', body: unknown) => Promise<T>, site: string, alive: () => boolean): Promise<'done' | 'gone'> {
  while (alive()) {
    const out = await call<SiteSignInResult>('sites.add.wait', { site, ms: WAIT_MS });
    if (!alive()) return 'gone';
    if (out.status === 'done') return 'done';
  }
  return 'gone';
}

/** The code and the approval page of a sign-in under way, a waiting line and Cancel. */
export function ApprovalBox({ signIn, host, t, onCancel }: { signIn: SignIn; host: string; t: Translate; onCancel(): void }) {
  return (
    <div className="oa-set-well oa-set-approval" data-testid="site-signin" data-site={signIn.site}>
      <span className="oa-set-field-label">{t('sharingApproveTitle', { host })}</span>
      <span className="oa-set-hint">{signIn.opened ? t('sharingApproveOpened') : t('sharingApproveOpen')}</span>
      <code className="oa-set-approval-code" data-testid="site-signin-code">
        {signIn.user_code}
      </code>
      <div className="oa-set-form-actions">
        <span className="oa-set-loading oa-set-push" role="status">
          <span className="oa-spinner" aria-hidden="true" />
          {t('sharingApproveWaiting')}
        </span>
        <a className="oa-set-ext" href={signIn.verification_uri_complete || signIn.verification_uri} target="_blank" rel="noopener noreferrer" data-testid="site-signin-page">
          {t('sharingApprovePage')}
          <Icon d={ICON.external} size={12} />
        </a>
        <SettingsButton variant="quiet" data-testid="site-signin-cancel" onClick={onCancel}>
          {t('dialog.cancel')}
        </SettingsButton>
      </div>
    </div>
  );
}

/** What a site's `…` menu offers. */
type SiteAction = 'signin' | 'signout' | 'default' | 'mirror' | 'remove';

/** One site of the list. */
function SiteRow({
  site,
  t,
  busy,
  signIn,
  onSwitch,
  onMenu,
  onSignIn,
  onCancelSignIn,
  onSync,
}: {
  site: SiteView;
  t: Translate;
  busy: boolean;
  signIn: SignIn | null;
  onSwitch(on: boolean): void;
  onMenu(anchor: HTMLElement): void;
  onSignIn(sync?: SyncMode): void;
  onCancelSignIn(): void;
  onSync(): void;
}) {
  const local = site.id === LOCAL_SITE;
  const host = siteHost(site);
  const locked = offByPreset(site);
  const offers = siteOffers(site, t);
  const shared = site.shared === 0 ? t('sharingSharedNone') : site.shared === 1 ? t('sharingSharedOne') : t('sharingSharedMany', { count: String(site.shared) });
  // One line per way when the two accounts differ; the line of the shares there goes after the last.
  const accounts = accountLines(site, t);
  const canSignIn = !local && site.enabled && !site.account && site.state !== 'unsupported' && !signIn;
  // Signed in for one way of a site with both: the other is its own approval (at the live origin for live).
  const second = !signIn && site.account ? secondSignIn(site) : null;
  const labelId = `oa-set-site-${site.id}`;
  return (
    <SettingsRow
      className="oa-set-site"
      data-site={site.id}
      data-state={site.state}
      data-enabled={String(site.enabled)}
      data-default={String(site.isDefault)}
      data-signin-pending={site.signIn ? 'true' : undefined}
      labelId={labelId}
      label={
        <>
          <span className={site.enabled ? undefined : 'oa-set-muted'}>{local ? t('sharingLocalName') : site.name}</span>
          {host && <span className="oa-set-muted">{host}</span>}
          {site.isDefault && <Tag tone="accent">{t('sharingDefault')}</Tag>}
          {site.insecure && (
            <Tag tone="warning" title={t('sharingInsecureHint')}>
              {t('sharingInsecure')}
            </Tag>
          )}
          {!site.enabled && <Tag>{t('sharingOff')}</Tag>}
        </>
      }
      hint={offers.length ? <span data-site-offers="">{offers.join(' · ')}</span> : <span data-site-offers="">{t('sharingOffersNothing')}</span>}
      detail={
        <>
          {local ? (
            <span className="oa-set-hint" data-site-account="">
              {shared}
            </span>
          ) : (
            accounts.map((line, i) => (
              <span key={i} className="oa-set-hint" data-site-account="" data-account-line={String(i)}>
                {i === accounts.length - 1 ? [line, shared].join(' · ') : line}
              </span>
            ))
          )}
          {second && (
            <span className="oa-set-hint" data-site-second-signin={second.sync}>
              {t(second.sync === 'live' ? 'sharingSignInLiveHint' : 'sharingSignInSnapshotHint', { host: second.host })}
            </span>
          )}
          {(site.state === 'offline' || site.state === 'unsupported') && (
            <SettingsNote tone="warning" data-site-problem="">
              {t(site.state === 'offline' ? 'sharingOffline' : 'sharingUnsupported', { problem: site.problem ?? '' })}
            </SettingsNote>
          )}
          {site.sync && <SyncLines sync={site.sync} t={t} />}
          {locked && <SettingsNote data-site-preset="">{t('sharingPresetOff')}</SettingsNote>}
          {signIn && <ApprovalBox signIn={signIn} host={signInHost(site, signIn.sync) || host} t={t} onCancel={onCancelSignIn} />}
        </>
      }
    >
      {!local && (
        <>
          {canSignIn && (
            <SettingsButton data-site-signin="" disabled={busy} onClick={() => onSignIn()}>
              {t('sharingSignIn')}
            </SettingsButton>
          )}
          {second && (
            <SettingsButton data-site-signin={second.sync} disabled={busy} onClick={() => onSignIn(second.sync)}>
              {t(second.sync === 'live' ? 'sharingSignInLive' : 'sharingSignInSnapshot')}
            </SettingsButton>
          )}
          {site.sync && site.enabled && (
            <SettingsButton data-site-sync="" disabled={busy} onClick={onSync}>
              {t('sharingSyncNow')}
            </SettingsButton>
          )}
          {site.account_url && (
            <a className="oa-set-ext" href={site.account_url} target="_blank" rel="noopener noreferrer" data-site-manage="">
              {t('sharingManage')}
              <Icon d={ICON.external} size={12} />
            </a>
          )}
          <button
            type="button"
            className="oa-set-icon-btn"
            aria-label={t('sharingMore', { name: site.name })}
            title={t('sharingMore', { name: site.name })}
            aria-haspopup="menu"
            data-site-menu=""
            disabled={busy}
            onClick={(event) => onMenu(event.currentTarget)}
          >
            <Icon d={ICON.more} size={16} />
          </button>
          <SettingsSwitch checked={site.enabled} disabled={busy || locked} aria-labelledby={labelId} data-site-switch="" onChange={onSwitch} />
        </>
      )}
    </SettingsRow>
  );
}

/**
 * How a site's live artifacts stand with this computer: the last sync, what waits to go up, the conflicts kept aside,
 * the offline copy; and, when syncing stopped, why (offline, the daily quota, an error) with the edits kept here.
 */
function SyncLines({ sync, t }: { sync: NonNullable<SiteView['sync']>; t: Translate }) {
  const words = syncWords(sync, t, {
    ago: (iso) => since(iso, Date.now(), t),
    clock: (iso) => new Date(iso).toLocaleTimeString(t('time.locale'), { hour: '2-digit', minute: '2-digit' }),
  });
  return (
    <>
      <span className="oa-set-hint" data-site-sync-state="" data-pending={String(sync.pending)} data-conflicts={String(sync.conflicts)}>
        {words.facts}
      </span>
      {words.mirror && (
        <span className="oa-set-hint" data-site-mirror="">
          {words.mirror}
        </span>
      )}
      {words.problem && (
        <SettingsNote tone="warning" data-site-sync-problem={words.problem.kind}>
          {words.problem.text}
        </SettingsNote>
      )}
    </>
  );
}

/** The `…` menu of a site. */
function SiteMenu({ site, view, anchor, t, onClose, onPick }: { site: SiteView; view: SitesView; anchor: HTMLElement; t: Translate; onClose(): void; onPick(action: SiteAction): void }) {
  const item = (action: SiteAction, label: string, danger = false) => (
    <button
      key={action}
      type="button"
      className="oa-menu-item"
      role="menuitem"
      data-site-action={action}
      {...(danger ? { 'data-danger': 'true' } : {})}
      onClick={() => {
        onClose();
        onPick(action);
      }}
    >
      <span className="oa-menu-label">{label}</span>
    </button>
  );
  const canDefault = !site.isDefault && defaultChoices(view).some((s) => s.id === site.id) && site.enabled;
  return (
    <Menu anchor={anchor} label={t('sharingMore', { name: site.name })} onClose={onClose}>
      {site.account ? item('signout', t('sharingSignOut')) : site.enabled && site.state !== 'unsupported' ? item('signin', t('sharingSignIn')) : null}
      {canDefault && item('default', t('sharingMakeDefault'))}
      {site.sync && item('mirror', site.mirror ? t('sharingMirrorStop') : t('sharingMirrorStart'))}
      {!site.builtin && (
        <>
          <div className="oa-menu-rule" role="separator" />
          {item('remove', t('sharingRemove'), true)}
        </>
      )}
    </Menu>
  );
}

/** Turning a site off, when there is something to ask: its shares there, or it being the default. */
function TurnOffDialog({ plan, t, onClose, onConfirm }: { plan: TurnOffPlan; t: Translate; onClose(): void; onConfirm(stopShares: boolean, nextDefault: string | null): void }) {
  const [next, setNext] = useState(plan.nextDefaults[0]?.id ?? '');
  const title = t('sharingOffTitle', { name: plan.site.name });
  const chosen = plan.isDefault && plan.nextDefaults.length ? next : null;
  return (
    <Dialog label={title} onClose={onClose} testId="site-off-dialog">
      <h2>{title}</h2>
      <p>{t('sharingOffBody')}</p>
      {plan.isDefault &&
        (plan.nextDefaults.length ? (
          <div className="oa-set-field">
            <label className="oa-set-field-label" htmlFor="oa-set-next-default">
              {t('sharingOffNextDefault')}
            </label>
            <SettingsSelect id="oa-set-next-default" data-testid="site-off-default" value={next} onChange={setNext}>
              {plan.nextDefaults.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </SettingsSelect>
          </div>
        ) : (
          <p data-testid="site-off-no-default">{t(plan.autoStops ? 'sharingOffNoDefaultAuto' : 'sharingOffNoDefault')}</p>
        ))}
      {plan.shared > 0 && <p data-testid="site-off-shared">{plan.shared === 1 ? t('sharingOffSharedOne') : t('sharingOffSharedMany', { count: String(plan.shared) })}</p>}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        {plan.shared > 0 ? (
          <>
            <button type="button" className="oa-btn" data-testid="site-off-hide" onClick={() => onConfirm(false, chosen)}>
              {t('sharingOffHide')}
            </button>
            <button type="button" className="oa-btn" data-danger="true" data-testid="site-off-stop" onClick={() => onConfirm(true, chosen)}>
              {plan.shared === 1 ? t('sharingOffStopOne') : t('sharingOffStopMany', { count: String(plan.shared) })}
            </button>
          </>
        ) : (
          <button type="button" className="oa-btn" data-danger="true" data-testid="site-off-confirm" onClick={() => onConfirm(false, chosen)}>
            {t('sharingOffConfirm')}
          </button>
        )}
      </div>
    </Dialog>
  );
}

/** Removing an added site: how many artifacts are still shared there first, then the daemon's refusal if it refuses. */
function RemoveDialog({ site, autoOff, t, onClose, onRemove }: { site: SiteView; autoOff: boolean; t: Translate; onClose(): void; onRemove(force: boolean): Promise<{ text: string; code: string } | null> }) {
  const [refusal, setRefusal] = useState<{ text: string; mayForce: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const title = t('sharingRemoveTitle', { name: site.name });
  const run = async (force: boolean) => {
    setBusy(true);
    const refused = await onRemove(force);
    setBusy(false);
    // A conflict the first time: artifacts are published there, and the daemon can leave them on this computer only.
    // Asked with force and refused again (snapshots there), or refused for another reason: only its words.
    if (refused !== null) setRefusal({ text: refused.text, mayForce: !force && refused.code === 'conflict' });
  };
  return (
    <Dialog label={title} onClose={onClose} testId="site-remove-dialog">
      <h2>{title}</h2>
      <p>{site.shared === 0 ? t('sharingRemoveNone') : site.shared === 1 ? t('sharingRemoveOne') : t('sharingRemoveMany', { count: String(site.shared) })}</p>
      {autoOff && <p data-testid="site-remove-auto">{t('sharingRemoveAuto')}</p>}
      {refusal && (
        <SettingsNote tone="danger" data-testid="site-remove-refusal">
          {refusal.text}
        </SettingsNote>
      )}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        {refusal?.mayForce ? (
          <button type="button" className="oa-btn" data-danger="true" data-testid="site-remove-force" disabled={busy} onClick={() => void run(true)}>
            {t('sharingRemoveForce')}
          </button>
        ) : (
          !refusal && (
            <button type="button" className="oa-btn" data-danger="true" data-testid="site-remove-confirm" disabled={busy} onClick={() => void run(false)}>
              {t('sharingRemove')}
            </button>
          )
        )}
      </div>
    </Dialog>
  );
}

/** Adding a site: its address, what it offers (`sites.probe`), a name, then the approval in the browser. */
function AddSiteDialog({ t, onClose, onAdded }: { t: Translate; onClose(): void; onAdded(name: string, code: string): void }) {
  const { api } = useSettings();
  const [address, setAddress] = useState('');
  const [insecureHttp, setInsecureHttp] = useState(false);
  const [probe, setProbe] = useState<SiteProbe | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<{ text: string; askHttp: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const alive = useRef(true);
  const flow = useRef<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    return () => {
      alive.current = false;
    };
  }, []);
  const url = siteAddressOf(address);
  const read = async (plainHttp: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const found = await api.call<SiteProbe>('sites.probe', { body: { url, ...(plainHttp ? { insecureHttp: true } : {}) } });
      setInsecureHttp(plainHttp);
      setProbe(found);
      setName(found.suggestedName);
    } catch (failure) {
      // Plain http beyond this computer: the daemon refuses it unless the person says the network is theirs.
      setError({ text: errorText(failure), askHttp: !plainHttp && errorCode(failure) === 'invalid_argument' && mayAskPlainHttp(url) });
    }
    setBusy(false);
  };
  const cancel = async () => {
    const site = flow.current;
    flow.current = null;
    if (site) await api.call('sites.add.cancel', { body: { site } }).catch(() => undefined);
  };
  const close = () => {
    void cancel();
    onClose();
  };
  const add = async () => {
    if (!probe) return;
    setBusy(true);
    setError(null);
    try {
      const started = await api.call<SiteSignInStart>('sites.add', { body: { url: probe.url, name: name.trim(), ...(insecureHttp ? { insecureHttp: true } : {}) } });
      flow.current = started.site;
      setSignIn({ ...started });
      const out = await waitForApproval((route, body) => api.call(route, { body }), started.site, () => alive.current && flow.current === started.site);
      if (out === 'done') {
        flow.current = null;
        onAdded(started.site, started.user_code);
      }
    } catch (failure) {
      if (alive.current) {
        flow.current = null;
        setSignIn(null);
        setError({ text: errorText(failure), askHttp: false });
      }
    }
    if (alive.current) setBusy(false);
  };
  const host = probe ? siteHost(probe) : '';
  const offers = probe ? siteOffers({ id: probe.suggestedName, caps: probe.caps }, t) : [];
  return (
    <Dialog label={t('sharingAddTitle')} onClose={close} wide testId="site-add-dialog">
      <h2>{t('sharingAddTitle')}</h2>
      {!probe ? (
        <form
          className="oa-set-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (url && !busy) void read(false);
          }}
        >
          <p className="oa-set-note">{t('sharingAddLead')}</p>
          <div className="oa-set-field">
            <label className="oa-set-field-label" htmlFor="oa-set-site-address">
              {t('sharingAddAddress')}
            </label>
            <input
              id="oa-set-site-address"
              ref={field}
              className="oa-set-input"
              data-testid="site-address"
              placeholder="https://"
              value={address}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setAddress(event.target.value);
                setError(null);
              }}
            />
          </div>
          {error && (
            <SettingsNote tone="danger" data-testid="site-add-error">
              {error.text}
            </SettingsNote>
          )}
          {error?.askHttp && (
            <div className="oa-set-well" data-testid="site-add-http">
              <span className="oa-set-hint">{t('sharingAddHttpAsk', { host: siteHost({ url }) })}</span>
              <div className="oa-set-form-actions">
                <SettingsButton data-testid="site-add-http-yes" disabled={busy} onClick={() => void read(true)}>
                  {t('sharingAddHttpYes')}
                </SettingsButton>
              </div>
            </div>
          )}
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={close}>
              {t('dialog.cancel')}
            </button>
            <button type="submit" className="oa-btn" data-primary="true" data-testid="site-probe" disabled={!url || busy}>
              {busy ? t('sharingAddReading') : t('sharingAddContinue')}
            </button>
          </div>
        </form>
      ) : (
        <div className="oa-set-form" data-testid="site-add-review" data-source={probe.source}>
          <div className="oa-set-site-head">
            {probe.icon && <img className="oa-set-site-icon" src={probe.icon} alt="" referrerPolicy="no-referrer" />}
            <span className="oa-set-site-title">
              <span className="oa-set-form-title" data-testid="site-add-name-shown">
                {probe.name}
              </span>
              <span className="oa-set-hint">{host}</span>
            </span>
          </div>
          <p className="oa-set-note" data-testid="site-add-offers">
            {offers.length ? offers.join(' · ') : t('sharingOffersNothing')}
          </p>
          <SettingsNote data-testid="site-add-upload">{t('sharingAddUpload', { host })}</SettingsNote>
          {probe.insecure && <SettingsNote tone="warning">{t('sharingAddInsecure', { host })}</SettingsNote>}
          {(probe.terms_url || probe.privacy_url) && (
            <p className="oa-set-note oa-set-links">
              {probe.terms_url && (
                <a className="oa-set-ext" href={probe.terms_url} target="_blank" rel="noopener noreferrer" data-testid="site-add-terms">
                  {t('sharingTerms')}
                  <Icon d={ICON.external} size={12} />
                </a>
              )}
              {probe.privacy_url && (
                <a className="oa-set-ext" href={probe.privacy_url} target="_blank" rel="noopener noreferrer" data-testid="site-add-privacy">
                  {t('sharingPrivacy')}
                  <Icon d={ICON.external} size={12} />
                </a>
              )}
            </p>
          )}
          {probe.known ? (
            <SettingsNote tone="warning" data-testid="site-add-known">
              {t('sharingAddKnown', { name: probe.known })}
            </SettingsNote>
          ) : (
            !signIn && (
              <div className="oa-set-field">
                <label className="oa-set-field-label" htmlFor="oa-set-site-name">
                  {t('sharingAddName')}
                </label>
                <input
                  id="oa-set-site-name"
                  className="oa-set-input"
                  data-testid="site-name"
                  value={name}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setName(event.target.value)}
                />
                <span className="oa-set-hint">{t('sharingAddNameHint')}</span>
              </div>
            )
          )}
          {signIn && (
            <ApprovalBox
              signIn={signIn}
              host={host}
              t={t}
              onCancel={() => {
                void cancel();
                setSignIn(null);
              }}
            />
          )}
          {error && (
            <SettingsNote tone="danger" data-testid="site-add-error">
              {error.text}
            </SettingsNote>
          )}
          {!signIn && (
            <div className="oa-dialog-actions">
              <button
                type="button"
                className="oa-btn"
                onClick={() => {
                  setProbe(null);
                  setError(null);
                }}
              >
                {t('sharingAddBack')}
              </button>
              {!probe.known && (
                <button type="button" className="oa-btn" data-primary="true" data-testid="site-add-submit" disabled={busy || !name.trim()} onClick={() => void add()}>
                  {t('sharingAddApprove')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** The settings below the list: the default site, automatic sharing, and sharing to the web as a whole. */
function SharingSettings({ view, t, busy, change }: { view: SitesView; t: Translate; busy: boolean; change(route: 'sites.default' | 'sites.settings', body: unknown): void }) {
  const choices = defaultChoices(view);
  const none = offersNone(view);
  const auto = autoShareOf(view);
  const autoReason =
    auto.block === 'webOff' ? t('sharingAutoWebOff') : auto.block === 'noDefault' ? t('sharingAutoNoDefault') : auto.block === 'notLive' ? t('sharingAutoNotLive', { name: auto.site }) : '';
  return (
    <SettingsGroup>
      <SettingsRow label={t('sharingDefaultSite')} labelFor="oa-set-default-site" hint={t('sharingDefaultSiteHint')}>
        <SettingsSelect
          id="oa-set-default-site"
          data-testid="default-site"
          value={view.defaultSite ?? ''}
          disabled={busy || (!choices.length && view.defaultSite === null)}
          onChange={(site) => change('sites.default', { site: site || null })}
        >
          {none && <option value="">{t('sharingNoDefault')}</option>}
          {choices.map((site) => (
            <option key={site.id} value={site.id}>
              {site.name}
            </option>
          ))}
        </SettingsSelect>
      </SettingsRow>
      <SettingsRow
        label={t('sharingAuto')}
        labelId="oa-set-auto-share"
        hint={t('sharingAutoHint')}
        detail={
          autoReason && (
            <SettingsNote tone={auto.on ? 'warning' : 'info'} data-testid="auto-share-reason">
              {autoReason}
            </SettingsNote>
          )
        }
      >
        <SettingsSwitch
          checked={auto.on}
          disabled={busy || auto.disabled}
          aria-labelledby="oa-set-auto-share"
          data-testid="auto-share"
          onChange={(on) => change('sites.settings', { autoShare: on ? 'auto' : 'manual' })}
        />
      </SettingsRow>
      <SettingsRow label={t('sharingWeb')} labelId="oa-set-sharing-web" hint={t('sharingWebHint')}>
        <SettingsSwitch checked={view.enabled} disabled={busy} aria-labelledby="oa-set-sharing-web" data-testid="sharing-enabled" onChange={(on) => change('sites.settings', { enabled: on })} />
      </SettingsRow>
    </SettingsGroup>
  );
}

/** The section. */
export function SharingSection() {
  const { api, t } = useSettings();
  const changes = usePage((s) => s.changes);
  const [view, setView] = useState<SitesView | null>(null);
  const [loadError, setLoadError] = useState<{ text: string; code: string } | null>(null);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ site: string; anchor: HTMLElement } | null>(null);
  const [turningOff, setTurningOff] = useState<TurnOffPlan | null>(null);
  const [removing, setRemoving] = useState<SiteView | null>(null);
  const [adding, setAdding] = useState(false);
  const [signIns, setSignIns] = useState<Record<string, SignIn>>({});
  /** The sign-ins this page is waiting on, by site: a wait ends when its site's entry is no longer the same object. */
  const waits = useRef(new Map<string, object>());
  /**
   * The codes of the sign-ins this page has seen end (the add dialog's, and each one waited on here). A list read while
   * one was under way still names it in `site.signIn`; such a list must not start a second wait on it.
   */
  const ended = useRef(new Set<string>());
  const latest = useRef(0);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
      waits.current.clear();
    },
    [],
  );

  const load = useCallback(
    async (fresh = false) => {
      const run = ++latest.current;
      try {
        const next = await api.call<SitesView>('sites', fresh ? { query: { fresh: '1' } } : undefined);
        if (run !== latest.current || !mounted.current) return;
        setView(next);
        setLoadError(null);
      } catch (failure) {
        if (run !== latest.current || !mounted.current) return;
        setLoadError({ text: errorText(failure), code: errorCode(failure) });
      }
    },
    [api],
  );
  // Read again when the library changes (a share made or stopped moves the counts); each site read afresh once.
  useEffect(() => {
    void load();
  }, [load, changes]);
  useEffect(() => {
    void load(true);
  }, [load]);

  /** Runs one change; the daemon's answer (the sites as they are now) replaces the list, else it is read again. */
  const run = async <T,>(route: Parameters<typeof api.call>[0], body: unknown, done?: (out: T) => void): Promise<boolean> => {
    setBusy(true);
    setError('');
    setSaid('');
    try {
      const out = await api.call<T>(route, { body });
      latest.current++;
      if (isView(out)) setView(out);
      else void load();
      done?.(out);
      return true;
    } catch (failure) {
      setError(t('sharingCouldNotChange', { error: errorText(failure) }));
      void load();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const waitFor = useCallback(
    async (signIn: SignIn, own: boolean) => {
      const token = {};
      waits.current.set(signIn.site, token);
      setSignIns((all) => ({ ...all, [signIn.site]: signIn }));
      const alive = () => mounted.current && waits.current.get(signIn.site) === token;
      try {
        const out = await waitForApproval((route, body) => api.call(route, { body }), signIn.site, alive);
        if (out === 'done' && alive() && own) setSaid(t('sharingSignedIn'));
      } catch (failure) {
        // A sign-in another window started (or one that ended meanwhile) is the list's to show, not an error here.
        if (alive() && own) setError(t('sharingCouldNotSignIn', { error: errorText(failure) }));
      }
      ended.current.add(signIn.user_code);
      if (waits.current.get(signIn.site) === token) {
        waits.current.delete(signIn.site);
        if (mounted.current) {
          setSignIns(({ [signIn.site]: _gone, ...rest }) => rest);
          void load();
        }
      }
    },
    [api, load, t],
  );

  // A sign-in the daemon is waiting on that this page did not start (another window, a reload): shown and waited on.
  useEffect(() => {
    // The add dialog waits on the site it adds itself.
    if (adding) return;
    for (const site of view?.sites ?? []) {
      if (site.signIn && !waits.current.has(site.id) && !ended.current.has(site.signIn.user_code)) {
        void waitFor({ site: site.id, user_code: site.signIn.user_code, verification_uri: site.signIn.verification_uri, verification_uri_complete: site.signIn.verification_uri_complete, opened: false }, false);
      }
    }
  }, [view, waitFor, adding]);

  const signIn = async (site: SiteView, sync?: SyncMode) => {
    setError('');
    setSaid('');
    try {
      const started = await api.call<SiteSignInStart>('sites.signin', { body: { site: site.id, ...(sync ? { sync } : {}) } });
      void waitFor({ ...started }, true);
    } catch (failure) {
      setError(t('sharingCouldNotSignIn', { error: errorText(failure) }));
    }
  };
  const cancelSignIn = (site: string) => {
    waits.current.delete(site);
    setSignIns(({ [site]: _gone, ...rest }) => rest);
    void api
      .call('sites.add.cancel', { body: { site } })
      .catch(() => undefined)
      .then(() => load());
  };

  const turn = (site: SiteView, on: boolean) => {
    if (on) {
      void run('sites.settings', { site: site.id, enabled: true });
      return;
    }
    const plan = view && turnOffPlan(view, site.id);
    if (!plan) return;
    if (plan.ask) setTurningOff(plan);
    else void run('sites.settings', { site: site.id, enabled: false });
  };
  const turnOff = async (plan: TurnOffPlan, stopShares: boolean, nextDefault: string | null) => {
    setTurningOff(null);
    if (nextDefault && !(await run('sites.default', { site: nextDefault }))) return;
    await run<SettingsAnswer>('sites.settings', { site: plan.site.id, enabled: false, ...(stopShares ? { stopShares: true } : {}) }, (out) => {
      if (out.failed?.length) setError(t('sharingCouldNotStop', { list: out.failed.map((f) => `${f.id}: ${f.message}`).join('; ') }));
    });
  };
  const remove = async (site: SiteView, force: boolean): Promise<{ text: string; code: string } | null> => {
    setError('');
    try {
      const out = await api.call<SitesView & { autoShareOff?: boolean }>('sites.remove', { body: { site: site.id, ...(force ? { force: true } : {}) } });
      latest.current++;
      if (isView(out)) setView(out);
      else void load();
      setRemoving(null);
      setSaid(t(out?.autoShareOff ? 'sharingRemovedAutoOff' : 'sharingRemoved', { name: site.name }));
      return null;
    } catch (failure) {
      return { text: errorText(failure), code: errorCode(failure) };
    }
  };
  const pick = (site: SiteView, action: SiteAction) => {
    if (action === 'signin') void signIn(site);
    else if (action === 'signout') void run('sites.signout', { site: site.id });
    else if (action === 'default') void run('sites.default', { site: site.id });
    else if (action === 'mirror') void run('sites.settings', { site: site.id, mirror: !site.mirror });
    else setRemoving(site);
  };

  if (!view) {
    if (loadError) {
      return (
        <div className="oa-set-stack" data-testid="sharing-settings" data-state="failed">
          <SettingsNote tone="danger">{loadError.code === 'not_found' ? t('sharingNoSites') : t('sharingCouldNotLoad', { error: loadError.text })}</SettingsNote>
          <div>
            <SettingsButton onClick={() => void load()}>{t('connectedSiteRetry')}</SettingsButton>
          </div>
        </div>
      );
    }
    return <Loading t={t} />;
  }
  const menuSite = menu ? view.sites.find((site) => site.id === menu.site) : undefined;
  const notes: ReactNode[] = [];
  if (loadError) notes.push(<SettingsNote key="load" tone="danger">{t('sharingCouldNotLoad', { error: loadError.text })}</SettingsNote>);
  if (!view.enabled) notes.push(<SettingsNote key="off" tone="warning" data-testid="sharing-off-note">{t('sharingWebOffNote')}</SettingsNote>);
  if (view.presetProblem) notes.push(<SettingsNote key="preset" tone="warning">{t('sharingPresetProblem', { problem: view.presetProblem })}</SettingsNote>);
  return (
    <div className="oa-set-stack" data-testid="sharing-settings" data-state="ready">
      {notes}
      <SettingsGroup
        title={t('sharingSites')}
        action={
          <SettingsButton data-testid="site-add" disabled={busy} onClick={() => setAdding(true)}>
            <Icon d={ICON.plus} size={14} />
            {t('sharingAdd')}
          </SettingsButton>
        }
      >
        {view.sites.map((site) => (
          <SiteRow
            key={site.id}
            site={site}
            t={t}
            busy={busy}
            signIn={signIns[site.id] ?? null}
            onSwitch={(on) => turn(site, on)}
            onMenu={(anchor) => setMenu(menu?.site === site.id ? null : { site: site.id, anchor })}
            onSignIn={(sync) => void signIn(site, sync)}
            onSync={() => site.sync && void run('remotes.sync', { name: site.sync.remote }, () => setSaid(t('sharingSynced')))}
            onCancelSignIn={() => cancelSignIn(site.id)}
          />
        ))}
        {(error || said) && (
          <SettingsRow
            detail={
              error ? (
                <SettingsNote tone="danger" data-testid="sharing-error">
                  {error}
                </SettingsNote>
              ) : (
                <SettingsNote tone="success" role="status" data-testid="sharing-said">
                  {said}
                </SettingsNote>
              )
            }
          />
        )}
      </SettingsGroup>
      <SharingSettings view={view} t={t} busy={busy} change={(route, body) => void run(route, body)} />
      {menu && menuSite && <SiteMenu site={menuSite} view={view} anchor={menu.anchor} t={t} onClose={() => setMenu(null)} onPick={(action) => pick(menuSite, action)} />}
      {turningOff && <TurnOffDialog plan={turningOff} t={t} onClose={() => setTurningOff(null)} onConfirm={(stop, next) => void turnOff(turningOff, stop, next)} />}
      {removing && <RemoveDialog site={removing} autoOff={removeTurnsAutoOff(view, removing)} t={t} onClose={() => setRemoving(null)} onRemove={(force) => remove(removing, force)} />}
      {adding && (
        <AddSiteDialog
          t={t}
          onClose={() => setAdding(false)}
          onAdded={(name, code) => {
            // The list on screen may have been read while the approval waited: it still names this sign-in.
            ended.current.add(code);
            setAdding(false);
            setError('');
            setSaid(t('sharingAdded', { name }));
            void load(true);
          }}
        />
      )}
    </div>
  );
}
