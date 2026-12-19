import { applySplices, attributeValue, elementPath, parseDcDocument, parseTemplate, replaceTemplate, setAttribute, type HtmlElement, type TemplateModel } from '@openartifactsai/dc';
import type { ElementSelection } from './selection.ts';

/** An explicitly authored identity; unlike a DOM id, it has no CSS or accessibility meaning. */
export const AUTHORED_LINK_ATTRIBUTE = 'data-oa-selection-id';
const ID = /^e_[0-9a-f]{32}$/;
const NON_STATIC = new Set(['sc-for', 'sc-if', 'dc-import', 'x-import', 'helmet', 'script', 'style', 'template', 'defs']);
const ROOT_WRAPPERS = new Set(['html', 'head', 'body', 'x-dc']);

/** True when a template element can receive a persistent `data-oa-selection-id`. */
export function canAssignAuthoredLinkId(element: HtmlElement): boolean {
  if (ROOT_WRAPPERS.has(element.tag)) return false;
  for (let at: HtmlElement | null = element; at; at = at.parent) {
    if (NON_STATIC.has(at.tag)) return false;
  }
  return true;
}

export function authoredLinkId(element: HtmlElement): string | null {
  const id = attributeValue(element, AUTHORED_LINK_ATTRIBUTE);
  if (!id || !ID.test(id)) return null;
  for (let at: HtmlElement | null = element; at; at = at.parent) {
    if (NON_STATIC.has(at.tag)) return null;
  }
  return id;
}

/** Resolve identity against current sources, never against a saved tree path. Duplicate markers fail closed. */
export function findAuthoredLink(id: string, boards: Iterable<readonly [string, TemplateModel]>): { board: string; item: ElementSelection } | null {
  if (!ID.test(id)) return null;
  let match: { board: string; item: ElementSelection } | null = null;
  for (const [board, model] of boards) {
    for (const [tid, element] of model.elements.entries()) {
      if (attributeValue(element, AUTHORED_LINK_ATTRIBUTE) !== id) continue;
      if (match || authoredLinkId(element) !== id) return null;
      match = { board, item: { tid, path: elementPath(model, element), instance: 0 } };
    }
  }
  return match;
}

/** A duplicated subtree must not claim the original's project-wide selection identities. */
export function withoutAuthoredLinkIds(html: string): string {
  if (!html.toLowerCase().includes(AUTHORED_LINK_ATTRIBUTE)) return html;
  const model = parseTemplate(html);
  const edits = model.elements.flatMap((element) => setAttribute(model, element, AUTHORED_LINK_ATTRIBUTE, null));
  return edits.length ? applySplices(html, edits) : html;
}

/** A copied artboard gets no authored identities from its source template. */
export function sourceForArtboardCopy(source: string): string {
  if (!source.toLowerCase().includes(AUTHORED_LINK_ATTRIBUTE)) return source;
  const doc = parseDcDocument(source);
  if (!doc.template) return source;
  const template = withoutAuthoredLinkIds(doc.template.text);
  return template === doc.template.text ? source : replaceTemplate(doc, template);
}
