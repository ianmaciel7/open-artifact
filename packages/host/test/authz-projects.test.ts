/**
 * Who is in a project: the folder's own owner and the people its shares name, and nobody by a link or by being a site
 * admin (`authz/projects.ts`).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { projectRole } from '../src/core/authz/projects.ts';
import type { FolderGrantRecord } from '../src/core/catalog/folders.ts';
import type { AgentPrincipal, Principal, UserPrincipal } from '../src/core/types.ts';

const folder = { id: 'fld_p', ownerUser: 'usr_owner' };
const user = (id: string, more: Partial<UserPrincipal> = {}): UserPrincipal => ({ kind: 'user', id, name: id, siteRole: 'member', ...more });
const grant = (subjectKind: FolderGrantRecord['subjectKind'], subject: string, role: FolderGrantRecord['role'], more: Partial<FolderGrantRecord> = {}): FolderGrantRecord => ({ folderId: folder.id, subjectKind, subject, role, createdBy: 'usr_owner', createdAt: '2026-01-01T00:00:00.000Z', expiresAt: null, ...more });
const all = {};
const now = new Date('2026-06-01T00:00:00.000Z');
const role = (principal: Principal, grants: FolderGrantRecord[] = [], config: { sharePeople?: ('email' | 'domain' | 'group')[] } = all) => projectRole(principal, folder, grants, config, now);

describe('who is in a project', () => {
  it('the folder’s own owner is its owner, and an agent of theirs too', () => {
    assert.equal(role(user('usr_owner')), 'owner');
    const agent: AgentPrincipal = { kind: 'agent', id: 'tok_1', user: user('usr_owner'), label: 'App', scopes: ['artifacts.read'] };
    assert.equal(role(agent), 'owner');
  });

  it('a person a share of the folder names is in it with that role, the highest of several', () => {
    const bo = user('usr_bo', { email: 'bo@example.com', emailVerified: true, groups: ['oidc:team'] });
    assert.equal(role(bo, [grant('user', 'usr_bo', 'viewer')]), 'viewer');
    assert.equal(role(bo, [grant('user', 'usr_bo', 'viewer'), grant('email', 'bo@example.com', 'editor'), grant('group', 'oidc:team', 'commenter')]), 'editor');
    assert.equal(role(bo, [grant('domain', 'example.com', 'commenter')]), 'commenter');
    assert.equal(role({ kind: 'agent', id: 'tok_2', user: bo, label: 'App', scopes: [] }, [grant('user', 'usr_bo', 'editor')]), 'editor');
  });

  it('a share that has run out, names someone else, is of another folder or of a kind the site turned off gives nothing', () => {
    const bo = user('usr_bo', { email: 'bo@example.com', emailVerified: true });
    assert.equal(role(bo, [grant('user', 'usr_bo', 'editor', { expiresAt: '2026-05-31T00:00:00.000Z' })]), null);
    assert.equal(role(bo, [grant('user', 'usr_cy', 'editor')]), null);
    assert.equal(role(bo, [grant('user', 'usr_bo', 'editor', { folderId: 'fld_other' })]), null);
    assert.equal(role(bo, [grant('email', 'bo@example.com', 'editor')], { sharePeople: ['group'] }), null);
    assert.equal(role(user('usr_bo', { email: 'bo@example.com' }), [grant('email', 'bo@example.com', 'editor')]), null, 'an address nobody vouched for');
  });

  it('a link gives nothing: not to a guest, not to nobody in particular, and no share means not in it', () => {
    assert.equal(role({ kind: 'guest', id: 'gst_1', name: 'G', link: 'lnk_1', artifact: folder.id, folder: folder.id }, [grant('user', 'gst_1', 'editor')]), null);
    assert.equal(role({ kind: 'anonymous' }), null);
    assert.equal(role(user('usr_bo')), null);
  });

  it('a site admin is in no project by being one', () => {
    const admin = user('usr_admin', { siteRole: 'admin' });
    assert.equal(role(admin), null);
    assert.equal(role(admin, [grant('user', 'usr_admin', 'commenter')]), 'commenter');
    assert.equal(projectRole(admin, { id: 'fld_own', ownerUser: 'usr_admin' }, [], all, now), 'owner');
  });
});
