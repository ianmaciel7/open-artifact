/** Owner-only read-side bridge for Page text drafts. Not registered as a route.
 * This helper returns a proposal, never a saved/delivered change; no writer is
 * available to it. Preparing a proposal does not approve its persistence.
 */
import { ARTIFACT_ID } from '@openartifactsai/protocol';
import { attestPageText, planPageText } from '@openartifactsai/server-sdk/frame/page-text-witness';
import { authenticate } from '../auth/session.ts';
import { currentRole } from '../authz/access.ts';
import { assertSameOrigin, cookieList, httpError, parseCookies, sessionCookie, type BaseCtx } from '../http.ts';
import type { ArtifactFiles } from '../link/services.ts';

const SHA = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX = 256*1024;
const denied = () => httpError('not_found','No editable Page preview is available.',{status:404});
const invalid = () => httpError('invalid_argument','Choose a stable text target and its exact file revision.',{status:400});
const conflict = () => httpError('conflict','The Page or its access changed. Read again before previewing.',{status:409});

interface Input { artifactId: string; target: string; replacement: string; expectedBase: string }
export interface OwnerPageTextPreview {
  readonly mode:'preview-only';
  readonly artifactId:string;
  readonly target:string;
  readonly base:string;
  readonly candidateSha:string;
  readonly before:string;
  readonly after:string;
}

/** Only future app-origin callers after guardAppOrigin; never use a page token,
 * agent grant, frame nonce, client DOM, or effective site-admin role as authority.
 * This first slice deliberately refuses custom identity/role policy until their
 * freshness contract is integrated. It also needs a bounded read primitive
 * before route activation: current ArtifactFiles.read buffers the whole file.
 */
export async function prepareOwnerPageTextPreview(
  request: Request, ctx: BaseCtx, files: Pick<ArtifactFiles,'read'>, input: Input,
): Promise<OwnerPageTextPreview> {
  if (request.method!=='POST'||new URL(request.url).origin!==ctx.config.appOrigin||
      request.headers.get('origin')!==ctx.config.appOrigin) throw httpError('not_granted','Use the app-origin preview.',{status:403});
  assertSameOrigin(request,ctx.config);
  if (ctx.plugins?.hasAuthenticate||ctx.plugins?.hasRoleHook||ctx.plugins?.hasArtifactsHook) throw denied();
  if (!input || typeof input.artifactId!=='string'||!ARTIFACT_ID.test(input.artifactId)||
      typeof input.target!=='string'||!ID.test(input.target)||typeof input.expectedBase!=='string'||!SHA.test(input.expectedBase)||
      typeof input.replacement!=='string'||input.replacement.length>4096) throw invalid();
  // Copy validated values before awaiting anything; no caller mutation in flight.
  const {artifactId,target,expectedBase,replacement}=input;
  const cookie=sessionCookie(ctx.config).name;
  if (cookieList(request.headers.get('cookie')).filter(([name])=>name===cookie).length!==1) throw denied();
  const token=parseCookies(request.headers.get('cookie'))[cookie];
  if (!token) throw denied();
  const auth=await authenticate(request,ctx);
  if (auth.credential!=='session'||auth.principal.kind!=='user'||!auth.sessionId||auth.invalid.includes('bearer')) throw denied();
  const userId=auth.principal.id,sessionId=auth.sessionId;
  async function accessNow() {
    // authenticate() can memoize by Request; directly recheck stored session.
    const session=await ctx.catalog.findSession(token);
    if (!session||session.idHash!==sessionId||session.userId!==userId||session.perRequest) throw denied();
    const access=await currentRole(ctx.catalog,ctx.config,artifactId,{kind:'user',id:userId},ctx.now());
    const a=access?.artifact;
    if (!a || access.role!=='owner'||a.ownerUser!==userId||a.trashedAt!==null||a.type!=='page'||a.typeRelease!==null) throw denied();
    return {grants:a.grantsVersion,epoch:await ctx.catalog.siteEpoch()};
  }
  const start=await accessNow();
  // The exact persisted file, not the runtime DOM or an agent's supplied witness.
  const file=await files.read(artifactId,'index.html');
  if (!file||file.bytes.length===0||file.bytes.length>MAX) throw denied();
  const bytes=new Uint8Array(file.bytes);
  let witness,plan;
  try { witness=attestPageText(bytes,target); plan=planPageText(bytes,target,replacement); }
  catch { throw invalid(); }
  if (witness.sourceSha!==file.etag||plan.if_match!==expectedBase) throw conflict();
  const finish=await accessNow();
  if (finish.grants!==start.grants||finish.epoch!==start.epoch) throw conflict();
  // A read-side check is not an atomic commit guard; a future persistence
  // approval must bind actor/session/artifact/path/base/hash and recheck live CAS.
  return {mode:'preview-only',artifactId,target,base:plan.if_match,candidateSha:plan.candidateSha,before:witness.oldText,after:replacement};
}
