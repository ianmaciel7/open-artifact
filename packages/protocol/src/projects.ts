/**
 * A project on a hosted site: a library folder at the top level that its owner marked as one. The folder stays what it
 * is (its artifacts, its sharing, its instructions and hand-off note); the project is a record of its own that points at
 * it, so that tasks, memory and conversations can later hang from the project and not from the folder's row.
 *
 * - Only a folder at the top level of its owner's tree is a project, and one folder is at most one project.
 * - Marking is the owner's own act, never automatic. A project grants nothing: who may open the folder is unchanged.
 * - {@link ProjectKind} says how the work in it goes; {@link ProjectView} is the view its work list opens in.
 * - A project is archived, not deleted with its folder: a folder that is a project is neither deleted nor moved under
 *   another folder ({@link PROJECT_ERRORS}). Its owner takes the mark off first (`remove`), which is refused once
 *   something hangs from the project.
 *
 * Platform neutral: no Node or DOM APIs.
 */

/** How the work of a project goes. `free`: no rule. */
export const PROJECT_KINDS = ['free', 'spec_first', 'prototype_first', 'docs'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

/** The views a project's work list can open in. */
export const PROJECT_VIEWS = ['list', 'board', 'calendar', 'table'] as const;
export type ProjectView = (typeof PROJECT_VIEWS)[number];

/** The kind a project has when none is given. */
export const PROJECT_KIND_DEFAULT: ProjectKind = 'free';
/** The view a project opens in when none is given. */
export const PROJECT_VIEW_DEFAULT: ProjectView = 'list';

/** `value` as a project kind, or undefined when it is not one. */
export function projectKind(value: unknown): ProjectKind | undefined {
  return typeof value === 'string' && (PROJECT_KINDS as readonly string[]).includes(value) ? (value as ProjectKind) : undefined;
}

/** `value` as a project view, or undefined when it is not one. */
export function projectView(value: unknown): ProjectView | undefined {
  return typeof value === 'string' && (PROJECT_VIEWS as readonly string[]).includes(value) ? (value as ProjectView) : undefined;
}

/** A project as an answer holds it. */
export interface Project {
  id: string;
  /** The folder it is. */
  folder_id: string;
  kind: ProjectKind;
  view: ProjectView;
  /** Changes with every write of the project; a write names the one it read. */
  etag: string;
  created_at: string;
  updated_at: string;
  /** Set while archived: kept and readable, and nothing new is opened in it. */
  archived_at?: string;
}

export const PROJECT_ERRORS = {
  /** 404: the folder is not a project. */
  notFound: 'project_not_found',
  /** 400: a kind not in {@link PROJECT_KINDS}, or a view not in {@link PROJECT_VIEWS}. */
  invalid: 'project_invalid',
  /** 409: marking a folder that is not at the top level of its owner's tree. */
  notTopLevel: 'project_not_top_level',
  /** 409: the `etag` given is not the project's now. */
  stale: 'project_stale',
  /** 409: deleting a folder that is a project, or moving it under another folder. */
  folderIsProject: 'folder_is_project',
} as const;

export type ProjectErrorCode = (typeof PROJECT_ERRORS)[keyof typeof PROJECT_ERRORS];
