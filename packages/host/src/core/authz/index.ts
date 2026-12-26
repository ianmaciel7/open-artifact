/**
 * Authorization: a principal's role on an artifact (`roles.ts`, pure over the rows) and the live lookup a page
 * token's holder goes through on every content-origin request (`access.ts`, over the catalog); a person's role on a
 * library folder, which what is in it inherits (`folders.ts`, pure over the rows); who is in a project (`projects.ts`, pure over the rows).
 */
export * from './roles.ts';
export * from './access.ts';
export * from './folders.ts';
export * from './projects.ts';
