/**
 * Types shared by the frame core (core.ts, local.ts), the inner shell
 * (client/shell.ts) and the Frame Runtime injected into the page
 * (client/runtime.ts). Types only: the client scripts are plain scripts with
 * no imports at run time.
 *
 * Page ⇄ inner shell messages follow the frame protocol (the
 * `__frame_*` envelope). Inner shell ⇄ server is this host's own HTTP API.
 */

/** The Frame Runtime contract this host reports in `__frame_init`. */
export type Contract = string;

/** What the server writes into the page as `window.__OPEN_ARTIFACTS_FRAME`, before the runtime loads. */
export interface FrameBoot {
  /** The inner shell's origin: the only window the runtime talks to. */
  shellOrigin: string;
  /** The artifact id. */
  id: string;
  /** The type key from the declaration. */
  key: string | null;
  /** Capabilities the page may use (backed here). */
  grants: string[];
  /** Declared capabilities this host cannot serve: they answer with an error code. */
  stubs: string[];
  contract: Contract;
  /** Relay the page's console errors to the inner shell (OPEN_ARTIFACTS_FRAME_DEBUG). */
  debug?: boolean;
}

/** What `window.__FRAME_PREAMBLE` carries. */
export interface FramePreamble {
  origins: string[];
}

/** A capability's config, as `__frame_init.capabilities[cap]` or a grant carries it. */
export interface CapGrant {
  config?: Record<string, unknown>;
}

/** `GET /api/frame/session`: what the inner shell needs to start. */
export interface FrameSession {
  id: string;
  title: string;
  key: string | null;
  /** The artifact files' manifest version (the `/_f/<ver>/` segment). */
  ver: string;
  contract: Contract;
  /** The page's origin for this viewer (on a site, it carries the page's read-only token). */
  contentOrigin: string;
  shellOrigin: string;
  /** The outer Shells besides a loopback one the inner shell may speak to (`FrameOrigins.outer`); absent: none. */
  outerOrigins?: string[];
  /** `shell`: the outer Shell answers `sample` with the viewer's own key (`FrameEnv.sampleBy`); absent: frame-host does. */
  sampleBy?: 'shell';
  /** The broker generation: calls stamped with another one are not run. */
  brokerGen: number;
  grants: string[];
  /** cap → error code. */
  stubs: Record<string, string>;
  /** cap → config, for `__frame_init.capabilities` and grants. */
  configs: Record<string, Record<string, unknown>>;
  /** The declaration's capabilities block, as written, less `dev` (the shell's own switch: see {@link dev}). */
  capabilities: Record<string, unknown>;
  flags: Record<string, boolean>;
  readyTimeoutS: number;
  /** The page frame's `sandbox`, for a restricted type (installed, or a project not trusted yet); absent: none. */
  sandbox?: string;
  /** false: the shell opens no link to another site for this page ({@link FrameEnv.outsideLinks}); absent: it does. */
  outsideLinks?: false;
  me: LocalUser;
  comments: { available: boolean; count: number };
  /** wakesIdle false: an idle agent is not woken; what is sent waits for its next turn. */
  agent: { available: boolean; name: string | null; wakesIdle?: boolean };
  /**
   * The view of a `snapshot`, on this computer (frame-host's headless Chrome) or on a site (a remote agent's browser):
   * it reads only, shows no toast, and does not wait out the usual deadlines before it says what it shows is final.
   * Absent: an ordinary view.
   */
  snapshot?: boolean;
  /** false: this view has no event stream (a site's snapshot): the shell opens none and is alone. Absent: it has one. */
  events?: false;
  /**
   * The Dev panel, where it is on and for the viewer who may use it (`dev.ts`: a page artifact that declares `dev`,
   * its owner, and the environment's word that no link or public access reaches the artifact); absent for anyone
   * else and anywhere else, told nothing of it. Its being here is what shows the inner shell's Dev button (the owner
   * writes notes there, questions or not). `duvidas`: the artifact's `duvidas` collection holds documents this viewer
   * may read.
   */
  dev?: { duvidas: boolean };
}

/** One open question of the Dev panel: a `duvidas` document's fields the panel shows, and no other. */
export interface DevDuvida {
  id: string;
  order: number;
  /** A message the owner only has to acknowledge, not a question (the document's `kind`); absent: a question. */
  kind?: 'recado';
  /** The question. */
  q: string;
  /** Why the agent asks; '' when it did not say. */
  why: string;
  /** The ready answers, in the order written. */
  options: string[];
  /** The index in `options` of the one the agent recommends; null: none. */
  rec: number | null;
  /** The agent's confidence word (`certo`, `provavel`, `chute`), as written; null: none. */
  conf: string | null;
  /**
   * The document's sha256, only where this viewer may answer the question from the panel (the declaration's `db`
   * capability lets them write the document): what `POST /api/frame/dev/duvidas/answer` takes as `if_match`. Absent:
   * the question is shown, and answered elsewhere.
   */
  sha256?: string;
}

/** `POST /api/frame/dev/duvidas/answer`: the owner's answer to one open question, and no other field. */
export interface DevAnswer {
  /** The question's id. */
  id: string;
  /** The answer: text that is not blank. */
  answer: string;
  /** The question's `sha256` as it was read: the answer is written only while the document still has it (else 409). */
  if_match: string;
  /** Pictures that go with it: asset ids, written as the document's `answerPhotos`. */
  photos?: string[];
}

/** What `POST /api/frame/dev/duvidas/answer` answers once the answer is written. */
export interface DevAnswered {
  id: string;
  /** When the server wrote it (milliseconds), as the document's `answeredAt` has it. */
  answeredAt: number;
}

/** `GET /api/frame/dev/duvidas?limit=&cursor=`: one page of the open questions, in `order` then id. */
export interface DevDuvidasPage {
  items: DevDuvida[];
  /** Every open question, whatever the page. */
  total: number;
  /** The documents of the collection this viewer may read, answered ones included. */
  documents: number;
  /**
   * There is more: the next page's `cursor`. It holds the revision of the list it was cut from: once the open
   * questions change, the read it is given to is refused with `stale_cursor` (409), and the list is read again from
   * the start.
   */
  next_cursor?: string;
}

/** Where a piece of the agent's work stands, as its `andamento` document says: with the owner, being done, queued, done. */
export type DevCardStatus = 'voce' | 'fazendo' | 'fila' | 'feito';

/** One piece of work of the Dev panel's Andamento: an `andamento` document's fields the panel shows, and no other. */
export interface DevCard {
  id: string;
  order: number;
  status: DevCardStatus;
  /** What the work is. */
  title: string;
  /** More about it; '' when the agent wrote none. */
  detail: string;
  /** Who does it, as the agent wrote it; '' when it did not say. */
  who: string;
  /** When the agent last changed it (milliseconds); null: it did not say. */
  updatedAt: number | null;
}

/** `GET /api/frame/dev/andamento`: the agent's work, by status then `order` then id. Read only. */
export interface DevAndamento {
  /** The first cards, at most `DEV_CARDS_MAX`. */
  items: DevCard[];
  /** Every card, whatever `items` holds. */
  total: number;
  /** Every card of each status, whatever `items` holds. */
  counts: Record<DevCardStatus, number>;
  /** The documents of the collection this viewer may read, those that are no card included. */
  documents: number;
  /** When an agent last read what the owner wrote, and which one (`meta/leitura`); null: none said so. */
  read: { at: number; by: string } | null;
}

/** How a point of the Dev panel's Plano stands: done, being done, waiting for the owner, not started. */
export type DevPlanState = 'confirmado' | 'execucao' | 'duvida' | 'planejado';

/** One answered question of `duvidas`, as the Plano says it. */
export interface DevDecided {
  id: string;
  q: string;
  /** The answer as text (`true` and `false` as Sim and Não). */
  answer: string;
  /** When it was answered (milliseconds); null: the document does not say. */
  answeredAt: number | null;
}

/** One point of the Dev panel's Plano: a card of `andamento`, or `perguntas`, which holds every question. */
export interface DevPlanNode {
  /** `perguntas`, or `trabalho:<card id>`. */
  key: string;
  state: DevPlanState;
  title: string;
  /** What the agent wrote of it (the card's `detail`); '' when it wrote none. */
  draft: string;
  /** The card's `who` and `updatedAt`. */
  who: string;
  updatedAt: number | null;
  /** The open questions of this point: the first ones, and how many there are. */
  questions: DevDuvida[];
  asked: number;
  /** Its answered questions: the last ones, and how many there are. */
  decided: DevDecided[];
  answered: number;
}

/** `GET /api/frame/dev/plano`: the agent's work and the questions as one path, from what is done to what is planned. Read only. */
export interface DevPlano {
  nodes: DevPlanNode[];
  /** What waits for the owner: every open question, and every card in `voce`. */
  openCount: number;
  /** The cards that `nodes` leaves out (`DEV_CARDS_MAX`). */
  left: number;
}

/** Where a note stands: just written, then as the agent says (`fixed` moves it to the history). */
export type DevNoteStatus = 'new' | 'seen' | 'fixing' | 'fixed';

/** Where on the page a note points: the comments' own element anchor, with the element's name and what finds it again. */
export interface DevNotePlace {
  /** The element's selector; '' for the page as a whole. */
  path: string;
  /** The point within the element, from 0 to 1 each way. */
  x: number;
  y: number;
  /** What a person calls the element (`button "Save"`). */
  label: string;
  /** Its selector, size, the point and the viewport, for the agent. */
  detail: string;
}

/** One note of the Dev panel: a `dev_notes` document's fields the panel shows, and no other. */
export interface DevNote {
  id: string;
  text: string;
  /** Asset ids (`_blob/<id>`). */
  photos: string[];
  place: DevNotePlace | null;
  status: DevNoteStatus;
  /** The agent's short reading of the note; '' when it wrote none. */
  understood: string;
  /** What the agent did; '' when it wrote none. */
  done: string;
  createdAt: number | null;
  /** When the agent last changed the status (milliseconds); null: it did not say. */
  statusAt: number | null;
}

/** `GET /api/frame/dev/notes`: the owner's notes, newest first. */
export interface DevNotes {
  /** Those not fixed yet, at most `DEV_NOTES_MAX`. */
  open: DevNote[];
  /** Those fixed, at most `DEV_NOTES_MAX`. */
  history: DevNote[];
  /** Every note, whatever the lists hold. */
  total: { open: number; history: number };
  /** Whether this viewer may write one: `no_db`, the artifact does not declare `db`; `no_rule`, its db rules refuse it. */
  write: 'yes' | 'no_db' | 'no_rule';
  /** Whether a note, or an answer, may carry pictures (the artifact declares `assets`, for this viewer). */
  photos: boolean;
}

/** What `POST /api/frame/dev/notes` (`{text, photos?, place?}`) answers once the note is written. */
export interface DevNoted {
  id: string;
  createdAt: number;
}

export interface LocalUser {
  id: string;
  name: string;
  avatarUrl: string | null;
  color: string;
  email: string | null;
  isOwner: boolean;
  canEdit: boolean;
}


export interface CapRequest {
  cap: string;
  method: string;
  args: unknown[];
  /** The inner shell's client id (room sender, own-publish echo). */
  client: string;
  brokerGen?: number;
}

export interface CapErrorBody {
  code: string;
  message: string;
  [extra: string]: unknown;
}

/** `POST /api/frame/cap` answer (always HTTP 200 once the request was understood). */
export type CapReply = { result: unknown; error?: undefined } | { error: CapErrorBody; result?: undefined };

/** Events of the inner shell's stream (`/api/frame/events`). */
export type FrameEvent =
  | { t: 'hello'; ver: string; brokerGen: number; peers: Peer[]; count: number }
  | { t: 'db'; paths: string[] }
  | { t: 'room'; topic: string; data: unknown; from: string; by: string | null }
  | { t: 'peers'; peers: Peer[] }
  | { t: 'files'; ver: string; paths: string[]; from?: string }
  | { t: 'comments'; count: number }
  /** The broker was rewired: a new generation, and the caps it now serves. */
  | { t: 'rewired'; brokerGen: number; caps: string[]; reason: 'type' | 'files' };

export interface Peer {
  peer: string;
  /** The viewer's id, when the declaration has `user`; else null. */
  by: string | null;
  /** The viewer's name under the `profile` scope; else ''. */
  name: string;
  presence: Record<string, unknown>;
  kind: 'user';
}

// ---- page ⇄ inner shell -------------------------------------------------------------------------

export interface CapCall {
  __frame_cap: true;
  cap: string;
  id: string;
  method: string;
  args: unknown[];
  brokerGen?: number;
  holds?: boolean;
}

export interface CapResult {
  __frame_cap_r: true;
  id: string;
  result?: unknown;
  error?: CapErrorBody;
}

export interface FrameInit {
  contract: Contract;
  changes: string[];
  flags: Record<string, boolean>;
  capabilities: Record<string, CapGrant>;
  usable: string[];
  theme: 'light' | 'dark' | 'system';
  hostVisible: boolean;
  hostOverlays: unknown[];
  hostSides: Record<string, unknown>;
  hostKeys: unknown[];
  hot: { gen: number; phase: 'final' | 'pending'; from: string | null };
  capBudgets: Record<string, Record<string, number>>;
  capWants: true;
  brokerGen: number;
  /** This host's: the inner shell's client id, so room events can tell "me". */
  client: string;
}


export const DEFAULT_CAP_BUDGETS: Record<string, Record<string, number>> = {
  mcp: { callTool: 130_000 },
  sample: { sample: 330_000 },
  endpoints: { fetch: 130_000 },
  assets: { upload: 270_000 },
};

/** Message of a call refused because it was stamped with an older broker generation. */
export const STALE_GEN_MESSAGE = 'not run: the artifact was updated';
/** Message of a pending call cut by `__frame_cap_rewired`. */
export const REWIRED_CUT_MESSAGE = 'may not have run: the artifact was updated before this call was answered';
/** Message of a call to a capability the running version does not declare. */
export const UNDECLARED_MESSAGE = 'the version this view runs does not declare it';
