/**
 * The app origin (decision 19): the home page, the Shell, the Library API, sharing and share links, platform-neutral.
 * A platform gives it {@link AppServices}; `createAppHandler` is the whole origin as one Fetch handler.
 */
export * from './services.ts';
export * from './security.ts';
export * from './views.ts';
export * from './pages.ts';
export * from './library.ts';
export * from './share.ts';
export { folderRoutes } from './folders.ts';
export { folderRequestsRoutes, FOLDER_REQUESTS_DEFAULT, FOLDER_REQUESTS_MAX, FOLDER_REQUESTS_ROUTE, type FolderRequestCounts, type FolderRequestsResponse } from './folder-requests.ts';
export { taskRoutes } from './tasks.ts';
export { folderPagePath, folderShareRoutes } from './folder-share.ts';
export { folderPageRoutes } from './folder-page.ts';
export * from './stream.ts';
export * from './routes.ts';
export { ACCOUNT_CONVERSATION_ROUTES, accountConversationRoutes } from './account-conversations.ts';
export { artifactChatPath, artifactChatRoutes } from './chat.ts';
export * from './error-page.ts';
export * from './audit.ts';
export * from './site-types.ts';
export * from './discovery.ts';
