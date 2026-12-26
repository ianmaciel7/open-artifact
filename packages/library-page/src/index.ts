/**
 * `@openartifactsai/library-page`: the Open Artifacts library page, for a host to mount where it lists the library. The
 * host hands it its routes and its app (`PageApi`, `PageHost`, the conversation list, and optionally an update offer
 * and release notes), maps the `--oa-page-*` tokens onto its own, and says its look on the page's root (`theme`,
 * `platform`). README.md says what each one is. The DOM-free half is `@openartifactsai/library-page/library`; the CSS
 * and the words alone (no React) are `@openartifactsai/library-page/styles` and `@openartifactsai/library-page/words`;
 * the settings view's logic alone is `@openartifactsai/library-page/settings`.
 */
export {
  type ChangelogReader,
  type ExternalStore,
  type FolderApi,
  type FolderCreateOptions,
  type FolderPatch,
  type PageApi,
  type PageUpdates,
  type PendingWindow,
  type SessionsSnapshot,
  type SettingsApi,
  type SettingsCall,
  type TasksApi,
  type UpdateOffer,
  type UpdateState,
  type UpdateWord,
} from './api.ts';
export { ArtifactsPage, type ArtifactsPageProps, type CardAction, type TileGroup } from './components/ArtifactsPage.tsx';
export { Dialog } from './components/Dialog.tsx';
export { ReleaseNotesList, ChangelogFooter, ChangelogView, UpcomingNotes, VersionBadge, WhatsNewPanel } from './changelog.tsx';
export { changelogState, closeChangelog, loadChangelog, loadUpcoming, markSeen, openChangelog, subscribeChangelog, whatsNew, type ChangelogState } from './changelog-state.ts';
export { EMPTY_SESSIONS, EnvProvider, usePageEnv, useSessionTitle, useUpdates, type PageEnv } from './env.tsx';
export { countByType, inRange, isFiltered, NO_FILTERS, NO_PROJECT, projectChoices, projectName, visibleArtifacts, type Filters, type ProjectChoice } from './filters.ts';
export { en, fallbackTranslate, fill, isKey, SETTINGS_EN, SETTINGS_ZH, translator, zh, type Key, type SettingsKey, type Translate } from './i18n.ts';
export { dragOffersLink, droppedLink, importFailure, isEditableTarget, PAGE_MOVE_TYPE, sharedLinkIn } from './import-link.ts';
export { accessWords, artifactActs, folderAccess, folderActs, folderStatus, isTheirs, previewWords, sharingKnown, type ArtifactActs, type FolderAccess, type FolderActs, type ListedIn, type PreviewWords } from './access.ts';
export {
  artifactShareActs,
  behindText,
  deleteBlocked,
  failureLines,
  folderItemActs,
  folderItemMark,
  folderSiteCards,
  isLocalLibrary,
  leftOutReason,
  newerProgress,
  placesOf,
  shareCardState,
  sitePreviewWords,
  sourceName,
  takesFolders,
  waitingShares,
  type ArtifactShareAct,
  type ShareCardState,
} from './folder-sharing.ts';
export { folderCells, folderIndex, folderLabel, folderTimes, listing, moveOptions, refusalWords, type Cell, type Entry, type Listing, type MoveOption, type MoveSubject } from './folders.ts';
export { ArtifactsIcon, ICON, TYPE_ORDER, TypeIcon, typeStyle } from './look.tsx';
export { createPageStore, StoreProvider, usePage, type CopiedArtifact, type DialogState, type FolderDialogState, type ImportDialogState, type Layout, type LoadStatus, type MoveConfirmState, folderProgressOf, type PageActions, type PageHost, type PageState, type PageStore, type PageStoreOptions, type Toast } from './store.ts';
export { scopedViewStorage, viewScope } from './view-preferences.ts';
export { injectStyles, PAGE_CSS, UPDATE_CSS } from './styles.ts';
export { ago, useNow } from './time.ts';
export { Action, UpdatePanel } from './updates.tsx';
export {
  bulkCapabilities,
  bulkMoveOptions,
  marqueeSelection,
  outermostSubjects,
  parseSelectionKey,
  pruneSelection,
  rangeSelection,
  selectionKey,
  toggleSelection,
  type BulkCapabilities,
  type SelectionSubject,
} from './selection.ts';
export * from './settings/index.ts';
export * from './library/index.ts';
