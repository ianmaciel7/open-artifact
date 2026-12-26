/**
 * Handing an artifact no session owns to an agent: the sessions online now, the apps that can start a new session for
 * it, and the sessions seen lately that the daemon can wake through their app, in one picker (`artifacts.assign`,
 * `artifacts.start`). For a new session the person also picks
 * the model and its reasoning effort, where the app lists them (`harnesses.models`). The empty artifact's page and the
 * Ask pane both show it.
 */

import type { SessionModelsResult } from '@openartifactsai/protocol';
import { Send, UserCheck } from 'lucide-react';
import { useEffect, useState, type MutableRefObject } from 'react';
import { Button, cn } from '@openartifactsai/ui';
import { api } from '../../lib/api.ts';
import { ago } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { handOver, type HandOverTo } from '../actions.ts';
import { START_MODEL_KEY, handOverChoices, handOverPick, handOverValue, modelGroups, modelPick, offersAppDefault, type HandOverChoices, type ModelPick, type StartableApp } from '../model.ts';
import { useShell } from '../store.ts';

/** The model and effort the person last started a session with in each app, by harness name. */
function lastModels(): Record<string, Partial<ModelPick>> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(START_MODEL_KEY) ?? '{}');
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, Partial<ModelPick>>) : {};
  } catch {
    return {};
  }
}

/** Keeps the person's choice for the app's next new session. */
function keepLastModel(harness: string, pick: ModelPick): void {
  try {
    localStorage.setItem(START_MODEL_KEY, JSON.stringify({ ...lastModels(), [harness]: pick }));
  } catch {
    // No storage: the choice lasts this page.
  }
}

/**
 * The models a new session of `app` can run on: `null` while the daemon is asked, none listed for an app that lists
 * none (or no app). Asked once per connection and page.
 */
function useSessionModels(app: StartableApp | null): SessionModelsResult | null {
  const adapter = app?.models ? app.adapter : null;
  const [lists, setLists] = useState<Record<string, SessionModelsResult>>({});
  useEffect(() => {
    if (!adapter) return;
    let live = true;
    void api.sessionModels(adapter).then((list) => live && setLists((had) => ({ ...had, [adapter]: list })));
    return () => {
      live = false;
    };
  }, [adapter]);
  return adapter ? (lists[adapter] ?? null) : { models: [] };
}

/**
 * Who the artifact can be handed to now, or `null` until the daemon said (or while `on` is false). Asked again on
 * every artifact refresh: sessions and apps come and go (`harness/changed`).
 */
export function useHandOverChoices(on = true): HandOverChoices | null {
  const artifact = useShell((state) => state.artifact);
  const [choices, setChoices] = useState<HandOverChoices | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    api.harnesses().then(
      (info) => live && setChoices(handOverChoices(info)),
      () => live && setChoices(handOverChoices(null)),
    );
    return () => {
      live = false;
    };
  }, [artifact, on]);
  return on ? choices : null;
}

/** The picker's value for the session that owns the artifact (`stay`). */
const STAY = 'stay';

/** There is someone to hand it to: a session online, an app that starts one, or a session the daemon can wake. */
export const offersHandOver = (choices: HandOverChoices | null): choices is HandOverChoices => !!choices && choices.sessions.length + choices.apps.length + choices.recent.length > 0;

/** The connected agent apps with no session to pick: what to do to use one of them. */
export function IdleApps({ choices }: { choices: HandOverChoices | null }) {
  if (!choices?.idle.length) return null;
  return (
    <p data-testid="hand-over-idle" className="mb-0 mt-1.5 text-xs text-fg-muted">
      {t('appsNoSession', { apps: choices.idle.join(', ') })}
    </p>
  );
}

/**
 * The picker and its Hand over button. `request`: what reaches the session with the artifact (`text`) and what the
 * pane's log says was sent (`shown`), read when the button is pressed; without it the session gets what waited.
 * `testid` names its parts for tests (`<testid>-box`, `-session`, `-button`; `-models`, `-model`, `-effort` for a new
 * session in an app that lists its models). `disabled`: what the person wrote cannot go as it is. `onDone`: it was
 * handed over (or a session was started for it). `submitRef` is given the button's action, for a box beside the picker
 * whose Enter key hands over too.
 *
 * `stay`: the artifact has an owner session. It is the picker's first choice and the one it starts on; with it picked
 * the button is the form's own Send (`stay.button`, a submit button) and `stay.send` runs. Any other choice moves the
 * artifact to the session picked, with what is in the box.
 *
 * `inChat`: it stands under the Chat's message box, with the look of that pane's own fields and button (panel.css).
 *
 * `flight`: whether a handing over is on its way, and what is said of it, where they are kept past the picker's own life.
 */
export function HandOverPicker({ choices, request, testid, size = 'md', disabled = false, onDone, submitRef, stay, flight, inChat = false }: {
  choices: HandOverChoices;
  request?: () => { text: string; shown: string } | null;
  testid: string;
  size?: 'md' | 'lg';
  disabled?: boolean;
  onDone?: () => void;
  submitRef?: MutableRefObject<(() => void) | null>;
  stay?: { label: string; button: string; send: () => void; disabled: boolean; status: string };
  flight?: { busy: boolean; status: string; set: (busy: boolean, status: string) => void };
  inChat?: boolean;
}) {
  const [chosen, setChosen] = useState('');
  const [own, setOwn] = useState({ busy: false, status: '' });
  const { busy, status } = flight ?? own;
  const setFlight = flight?.set ?? ((now: boolean, said: string): void => setOwn({ busy: now, status: said }));
  /** What the person picked in this picker, by harness name; before that, what they last started a session with. */
  const [picked, setPicked] = useState<Record<string, Partial<ModelPick>>>(lastModels);
  const offered = handOverPick(choices, chosen);
  // With an owner the picker stays on it until the person picks another that is still offered.
  const pick = stay && (chosen === '' || offered !== chosen) ? STAY : offered;
  const app = choices.apps.find((a) => handOverValue({ adapter: a.adapter }) === pick) ?? null;
  const models = useSessionModels(app);
  const on = modelPick(models, app ? picked[app.harness] : undefined);
  const efforts = models?.models.find((m) => m.id === on.model)?.efforts ?? [];
  const groups = modelGroups(models);
  const choose = (next: Partial<ModelPick>): void => {
    if (app) setPicked((had) => ({ ...had, [app.harness]: { ...on, ...next } }));
  };
  const target = (): HandOverTo | null => {
    const session = [...choices.sessions, ...choices.recent].find((s) => handOverValue({ session: s.key }) === pick);
    if (session) return { session: session.key, label: session.label };
    return app ? { adapter: app.adapter, label: app.label, ...(on.model ? { model: on.model, ...(on.effort ? { effort: on.effort } : {}) } : {}) } : null;
  };
  const submit = async (): Promise<void> => {
    const to = target();
    // Not while the app's models are still asked for: the session starts on what the person sees picked.
    if (!to || busy || disabled || !models) return;
    if (app && models.models.length) keepLastModel(app.harness, on);
    setFlight(true, t('adapter' in to ? 'startingSession' : 'assigning', { app: to.label }));
    const said = request?.();
    // Done, the artifact has its owner and this picker goes: the Ask pane says what happened. A new session that
    // takes the artifact over itself leaves the picker up meanwhile, so it says so here too.
    const failure = await handOver(to, said?.text ?? null, said?.shown, !!stay);
    setFlight(false, failure ?? ('adapter' in to ? useShell.getState().askStatus : ''));
    if (failure === null) {
      // Moved: the picker is back on the owner, which is the one picked now.
      setChosen('');
      onDone?.();
    }
  };
  if (submitRef) submitRef.current = () => (pick === STAY ? stay?.send() : void submit());
  const fieldClass = inChat ? 'chat-field' : cn('rounded-lg border border-line bg-surface-2 px-2 text-[13px] text-fg outline-none focus:border-accent', size === 'lg' ? 'h-9' : 'h-8');
  const buttonClass = inChat ? 'chat-send' : undefined;
  const sessions = choices.sessions.map((s) => (
    <option key={s.key} value={handOverValue({ session: s.key })}>
      {s.label}
    </option>
  ));
  const apps = choices.apps.map((a) => (
    <option key={a.adapter} value={handOverValue({ adapter: a.adapter })}>
      {t('assignNewSession', { app: a.label })}
    </option>
  ));
  // A session that is not online has no title the person gave it everywhere: when it was last heard from tells them apart.
  const recent = choices.recent.map((s) => (
    <option key={s.key} value={handOverValue({ session: s.key })}>
      {s.seenAt ? `${s.label} · ${ago(s.seenAt)}` : s.label}
    </option>
  ));
  const kinds = [sessions, apps, recent].filter((kind) => kind.length > 0).length + (stay ? 1 : 0);
  return (
    <div data-testid={`${testid}-box`}>
      <div className="flex items-center gap-2">
        <select
          data-testid={`${testid}-session`}
          aria-label={t(stay ? 'askTarget' : 'assignPick')}
          title={stay ? t('askTarget') : undefined}
          value={pick}
          disabled={busy}
          onChange={(event) => setChosen(event.target.value)}
          className={`${fieldClass} min-w-0 flex-1`}
        >
          {/* Groups only when more than one kind is offered: one kind needs no heading. */}
          {stay ? <option value={STAY}>{stay.label}</option> : null}
          {kinds > 1 ? (
            <>
              {sessions.length ? <optgroup label={t('assignGroupSessions')}>{sessions}</optgroup> : null}
              {apps.length ? <optgroup label={t('assignGroupApps')}>{apps}</optgroup> : null}
              {recent.length ? <optgroup label={t('assignGroupRecent')}>{recent}</optgroup> : null}
            </>
          ) : (
            <>
              {sessions}
              {apps}
              {recent}
            </>
          )}
        </select>
        {pick === STAY && stay ? (
          <Button type="submit" size={size} variant="primary" className={buttonClass} disabled={busy || stay.disabled} icon={inChat ? undefined : <Send className="size-3.5" />}>
            {stay.button}
          </Button>
        ) : (
          <Button size={size} variant="primary" className={buttonClass} data-testid={`${testid}-button`} disabled={busy || disabled || !pick || !models} icon={<UserCheck className="size-3.5" />} onClick={() => void submit()}>
            {t('assignButton')}
          </Button>
        )}
      </div>
      {app?.models && (!models || models.models.length > 0) && (
        <div data-testid={`${testid}-models`} className="mt-1.5 flex items-center gap-2">
          <select
            data-testid={`${testid}-model`}
            aria-label={t('startModel')}
            title={t('startModel')}
            value={on.model}
            disabled={busy || !models}
            onChange={(event) => choose({ model: event.target.value, effort: '' })}
            className={`${fieldClass} min-w-0 flex-1`}
          >
            {!models && <option value="">{t('startModelsLoading')}</option>}
            {/* An app that names no default: the session can start on whatever the app itself would use. */}
            {offersAppDefault(models) && <option value="">{t('startModelDefault')}</option>}
            {groups.map(({ group, models: listed }) => {
              const options = listed.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ));
              return group && groups.length > 1 ? (
                <optgroup key={group} label={group}>
                  {options}
                </optgroup>
              ) : (
                options
              );
            })}
          </select>
          {efforts.length > 0 && (
            <select
              data-testid={`${testid}-effort`}
              aria-label={t('startEffort')}
              title={t('startEffort')}
              value={on.effort}
              disabled={busy}
              onChange={(event) => choose({ effort: event.target.value })}
              className={`${fieldClass} max-w-[45%] shrink-0`}
            >
              {efforts.map((e) => (
                <option key={e.id} value={e.id}>
                  {t('startEffortOption', { effort: e.label })}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <p role="status" className="mb-0 mt-1.5 text-xs text-fg-muted">
        {pick === STAY && stay ? stay.status : status}
      </p>
    </div>
  );
}
