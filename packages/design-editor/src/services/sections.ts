import { editDesignSections, pageOf, readDesignSections, sectionOfBoard } from '@openartifactsai/design-core';
import { toast } from '@openartifactsai/ui';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { viewportCenter } from './commands.ts';

/** Creates a frame and assigns the selected boards as one undoable canvas change. */
export function addCanvasSection(): void {
  const doc = useDocument.getState();
  const { page, screen, selection } = useView.getState();
  if (doc.readOnly || screen || (page === null && doc.canvas.pages.length)) return;
  if (selection.kind !== 'none' && (selection.kind !== 'objects' || selection.notes.length || !selection.boards.length)) return;
  const paths = selection.kind === 'objects' ? selection.boards : [];
  const members = paths.map(path => doc.canvas.boards[path]);
  if (members.some(b => !b || b.locked || sectionOfBoard(doc.canvas, b) || pageOf(doc.canvas, b) !== page)) {
    toast.add({ title: 'Select unlocked artboards without a section.' });
    return;
  }
  const center = viewportCenter();
  const padding = 32;
  const x = members.length ? Math.floor(Math.min(...members.map(b => b!.x)) - padding) : Math.round(center.x - 240);
  const y = members.length ? Math.floor(Math.min(...members.map(b => b!.y)) - padding) : Math.round(center.y - 150);
  const w = members.length ? Math.max(48, Math.ceil(Math.max(...members.map(b => b!.x + b!.w)) - x + padding)) : 480;
  const h = members.length ? Math.max(48, Math.ceil(Math.max(...members.map(b => b!.y + b!.h)) - y + padding)) : 300;
  const names = new Set(Object.values(readDesignSections(doc.canvas.sections)?.items ?? {}).map(section => section.title));
  let number = 1;
  while (names.has(`Section ${number}`)) number += 1;
  const id = `section-${crypto.randomUUID().replaceAll('-', '')}`;
  let next = editDesignSections(doc.canvas, { kind: 'create', id, item: { title: `Section ${number}`, x, y, w, h, ...(page ? { page } : {}) } });
  for (const path of paths) {
    if (!next) break;
    next = editDesignSections(next, { kind: 'assign', id, path });
  }
  if (!next) {
    toast.add({ title: 'Could not create this section.' });
    return;
  }
  const updated = next;
  doc.updateCanvas(() => updated, 'Create section');
  toast.add({ title: `Created Section ${number}.` });
}

export function removeCanvasSectionMembership(): void {
  const doc = useDocument.getState();
  const { screen, selection } = useView.getState();
  if (doc.readOnly || screen || selection.kind !== 'objects' || selection.notes.length || selection.boards.length !== 1) return;
  const next = editDesignSections(doc.canvas, { kind: 'assign', path: selection.boards[0]!, id: null });
  if (!next) return;
  doc.updateCanvas(() => next, 'Remove from section');
  toast.add({ title: 'Removed from section.' });
}
