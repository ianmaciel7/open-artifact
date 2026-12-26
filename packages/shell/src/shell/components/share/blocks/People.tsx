/**
 * A card's people with access: the owner, the people and groups it is shared with by name (a site's), and the guests
 * who joined through a link, each with a role menu and Remove; on a site, "Add people" first.
 *
 * Every change goes through `change` (this network's `artifact.share`, a site's `shares.settings {sharing}`, or a
 * site's own Shell's `artifact.share`): the block does not know which.
 */

import type { CloudAgentAccess, CloudMember, ShareCloudView, ShareGuest, ShareRequest, ShareRole, ShareView, SitePeopleKind } from '@openartifactsai/protocol';
import { Bot, ChevronDown } from 'lucide-react';
import { AddPeople as SharedAddPeople, CloudOwnerRow as SharedOwnerRow, GuestRow as SharedGuestRow, MemberRow as SharedMemberRow } from '../../../../components/CloudShare.tsx';
import { ago, avatarColor, initials } from '../../../../lib/format.ts';
import { t } from '../../../../lib/i18n.ts';
import { sortedGuests } from '../../../model.ts';
import { useBoot, useShell } from '../../../store.ts';
import { Label, ROW } from '../parts.tsx';

/** One change of who may open it, as `artifact.share` takes it. Resolves `false` when it failed. */
export type ShareChange = (change: Omit<ShareRequest, 'id'>) => Promise<boolean>;

/** The owner on this computer: their name, "(you)", "This computer". */
export function OwnerRow() {
  const boot = useBoot();
  const name = boot.userName || t('you');
  return (
    <div className={ROW}>
      <div className="grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-white" style={{ background: avatarColor(`local${name}`) }}>
        {initials(name)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate">
          {name}
          {boot.userName ? <span className="text-fg-muted"> {t('you')}</span> : null}
        </div>
        <div className="truncate text-xs text-fg-muted">{t('thisComputer')}</div>
      </div>
      <span className="inline-flex h-8 items-center gap-1.5 px-2.5 text-fg-subtle">
        {t('owner')}
        <ChevronDown className="size-3.5" />
      </span>
    </div>
  );
}

/** Someone who joined through a link: online or when last seen, their role, Remove. */
export function GuestRow({ guest, view, change }: { guest: ShareGuest; view: ShareView; change: ShareChange }) {
  return (
    <SharedGuestRow
      guest={guest}
      links={view.links}
      pick={(role) => void change({ guests: { [guest.id]: role } })}
      removeBody={t('removeBody')}
      remove={() => void change({ guests: { [guest.id]: null } })}
    />
  );
}

/** The signed-in person on the site whose Shell this is, and `change`, as the shared rows take them. */
function useRowShare(change: ShareChange) {
  const me = useShell((state) => state.boot?.cloud?.user?.id);
  return { me, change };
}

/** The owner on a site: their avatar, name and email, "(you)" when it is the person looking. */
export function CloudOwnerRow({ cloud }: { cloud: ShareCloudView }) {
  const me = useShell((state) => state.boot?.cloud?.user?.id);
  return <SharedOwnerRow cloud={cloud} share={{ me }} />;
}

/**
 * One person, address, domain or group it is shared with: their role menu and Remove access. One of a kind the site no
 * longer shares with (`kinds`) is greyed, says so, and offers Remove only: the site keeps them and gives them nothing.
 */
export function MemberRow({ member, canManage, change, kinds }: { member: CloudMember; canManage: boolean; change: ShareChange; kinds?: readonly SitePeopleKind[] }) {
  return <SharedMemberRow member={member} canManage={canManage} share={useRowShare(change)} {...(kinds ? { kinds } : {})} />;
}

/**
 * "Add people": email addresses or `@domain`s, as far as the site allows them (`kinds`), the role they get, and Add.
 * `roles`: the ones the site offers.
 */
export function AddPeople({ change, roles, kinds }: { change: ShareChange; roles?: readonly ShareRole[]; kinds?: readonly SitePeopleKind[] }) {
  return <SharedAddPeople share={{ change }} {...(roles ? { roles } : {})} {...(kinds ? { kinds } : {})} />;
}

/** What the line under an agent app's name says: when it connected, how many connections, its names in the chat. */
export function agentLine(agent: CloudAgentAccess, when: string): string {
  return [
    when ? t('agentSince', { when }) : '',
    agent.connections > 1 ? t('agentConnections', { count: agent.connections }) : '',
    agent.aliases?.length ? t('agentInChat', { names: agent.aliases.map((alias) => `@${alias}`).join(', ') }) : '',
  ].filter(Boolean).join(' · ');
}

/**
 * The agent apps connected to the owner's account (`cloud.agents`, the owner's view only): each reaches the artifact as
 * the owner, so it is in no list of people. Nothing to change here: a connection is ended where it was made.
 */
export function Agents({ agents }: { agents: readonly CloudAgentAccess[] }) {
  if (!agents.length) return null;
  return (
    <div data-share-agents="">
      <Label>{t('agentsWithAccess')}</Label>
      <p className="mb-1 mt-0 text-xs text-fg-muted">{t('agentsWithAccessNote')}</p>
      {agents.map((agent) => (
        <div key={agent.id} className={ROW} data-share-agent="">
          <div className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-2 text-fg-muted">
            <Bot className="size-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate">{agent.label}</div>
            <div className="text-xs text-fg-muted">{agentLine(agent, ago(agent.since))}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The guests who joined through a link (or "No one has joined yet" on this network). */
function Guests({ view, change, empty }: { view: ShareView; change: ShareChange; empty: boolean }) {
  const guests = sortedGuests(view);
  if (!guests.length && !empty) return null;
  return (
    <>
      <Label>{t('joinedPeople')}</Label>
      {guests.length ? guests.map((guest) => <GuestRow key={guest.id} guest={guest} view={view} change={change} />) : <div className="pb-0.5 pt-1.5 text-xs text-fg-muted">{t('noneJoined')}</div>}
    </>
  );
}

/**
 * The people block. On this network: the owner here and who joined. On a site (`view.cloud`): Add people when this
 * computer may change it, the owner, the people and groups by name, and who joined.
 */
export function PeopleBlock({ view, change, roles, kinds }: { view: ShareView; change: ShareChange; roles?: readonly ShareRole[]; kinds?: readonly SitePeopleKind[] }) {
  const cloud = view.cloud;
  if (!cloud) {
    return (
      <section data-share-block="people">
        <Label>{t('peopleWithAccess')}</Label>
        <OwnerRow />
        <Guests view={view} change={change} empty />
      </section>
    );
  }
  return (
    <section data-share-block="people">
      {cloud.canManage ? <AddPeople change={change} {...(roles ? { roles } : {})} {...(kinds ? { kinds } : {})} /> : null}
      <Label>{t('peopleWithAccess')}</Label>
      <CloudOwnerRow cloud={cloud} />
      {cloud.members.map((member) => (
        <MemberRow key={member.id} member={member} canManage={cloud.canManage} change={change} {...(kinds ? { kinds } : {})} />
      ))}
      {!cloud.members.length ? <div className="pb-0.5 pt-1.5 text-xs text-fg-muted">{t('noMembers')}</div> : null}
      <Guests view={view} change={change} empty={false} />
      {cloud.agents ? <Agents agents={cloud.agents} /> : null}
    </section>
  );
}
