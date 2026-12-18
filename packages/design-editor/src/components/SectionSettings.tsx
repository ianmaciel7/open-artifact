import { useState } from 'react';
import { editDesignSections, MAX_SECTION_SIZE, MIN_SECTION_SIZE, pageOf, readDesignSections, sectionOfBoard, type DesignSection } from '@openartifactsai/design-core';
import { Button, Dialog } from '@openartifactsai/ui';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';

const fieldClass = 'h-8 w-full rounded-control border border-line bg-surface-2 px-2 text-[13px] outline-none focus:border-accent';
const fields = [['x', 'X position'], ['y', 'Y position'], ['w', 'Width'], ['h', 'Height']] as const;

const draftOf = (s: DesignSection) => ({ title: s.title, x: String(s.x), y: String(s.y), w: String(s.w), h: String(s.h) });

/** Page-scoped controls outside the hit-test layers, so keyboard and pointer access work in both renderers. */
export function SectionSettings({ sectionId, onClose }: { sectionId: string; onClose: () => void }) {
  const canvas = useDocument(s => s.canvas);
  const page = useView(s => s.page);
  const items = Object.entries(readDesignSections(canvas.sections)?.items ?? {}).filter(([, s]) => pageOf(canvas, s) === page);
  const initial = items.find(([key]) => key === sectionId) ?? items[0];
  const [id, setId] = useState(initial?.[0] ?? '');
  const [original, setOriginal] = useState(initial?.[1]);
  const [draft, setDraft] = useState(() => initial ? draftOf(initial[1]) : { title: '', x: '', y: '', w: '', h: '' });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const selected = items.find(([key]) => key === id)?.[1];
  const doc = useDocument.getState();
  const canEdit = Boolean(selected && original && !doc.readOnly && !useView.getState().screen);
  const save = (remove: boolean): void => {
    const live = useDocument.getState();
    const view = useView.getState();
    const items = readDesignSections(live.canvas.sections)?.items;
    const current = items && Object.hasOwn(items, id) ? items[id] : undefined;
    if (live.readOnly || view.screen || !current || pageOf(live.canvas, current) !== view.page) return setError('This section is no longer editable.');
    if (!original || current.page !== original.page || current.title !== original.title || fields.some(([key]) => current[key] !== original[key])) {
      return setError('This section changed. Close and reopen this dialog before editing it.');
    }
    let next = live.canvas;
    if (remove) {
      const changed = editDesignSections(next, { kind: 'remove', id });
      if (!changed) return setError('Could not remove this section.');
      next = changed;
    } else {
      const [x, y, w, h] = [draft.x, draft.y, draft.w, draft.h].map(s => s.trim() ? Number(s) : NaN) as [number, number, number, number];
      const title = draft.title.trim();
      if (!title || ![x, y, w, h].every(Number.isFinite)) return setError('Enter a title and valid dimensions and position.');
      if (title !== current.title) {
        const changed = editDesignSections(next, { kind: 'rename', id, title });
        if (!changed) return setError('Could not rename this section.');
        next = changed;
      }
      if (w !== current.w || h !== current.h) {
        const changed = editDesignSections(next, { kind: 'resize', id, w, h });
        if (!changed) return setError(`Width and height must be between ${MIN_SECTION_SIZE} and ${MAX_SECTION_SIZE} canvas pixels.`);
        next = changed;
      }
      if (x !== current.x || y !== current.y) {
        const changed = editDesignSections(next, { kind: 'move', id, dx: x - current.x, dy: y - current.y });
        if (!changed) return setError('Could not move this section. Check the position and whether any member is locked.');
        next = changed;
      }
    }
    if (next !== live.canvas) live.updateCanvas(() => next, remove ? 'Delete section' : 'Edit section');
    onClose();
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}
    title={confirmDelete ? 'Delete section?' : 'Manage sections'}
    description={confirmDelete ? 'Only the section frame will be removed. Its artboards stay on this page.' : 'Edit the sections on this page. Moving a section moves its unlocked artboards together.'}
    finalFocus={() => document.querySelector<HTMLElement>('[data-canvas-surface]')}
    footer={confirmDelete ? <>
      <Button onClick={() => { setConfirmDelete(false); setError(''); }}>Back</Button>
      <Button variant="danger" disabled={!canEdit} onClick={() => save(true)}>Delete section</Button>
    </> : <>
      <Button className="mr-auto" disabled={!canEdit} onClick={() => { setConfirmDelete(true); setError(''); }}>Delete section…</Button>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!canEdit} onClick={() => save(false)}>Save</Button>
    </>}>
    {!confirmDelete ? <>
      <label className="mb-3 block">Section
        <select className={fieldClass} value={selected ? id : ''} onChange={e => {
          const item = items.find(([key]) => key === e.target.value);
          if (!item) return;
          setId(item[0]); setOriginal(item[1]); setDraft(draftOf(item[1])); setError('');
        }}>
          {!selected ? <option value="" disabled>Select a section</option> : null}
          {items.map(([key, item]) => <option key={key} value={key}>{item.title} ({item.x}, {item.y})</option>)}
        </select>
      </label>
      <fieldset disabled={!canEdit}>
        <label className="mb-2 block">Title
          <input className={fieldClass} maxLength={200} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          {fields.map(([key, label]) => <label key={key}>{label}
            <input type="number" step="any" className={fieldClass} value={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
          </label>)}
        </div>
      </fieldset>
    </> : <p>{original?.title}</p>}
    {error ? <p className="mt-3 text-[13px]" role="alert">{error}</p> : null}
  </Dialog>;
}

/** Adds the chosen boards without relocating or replacing any existing member. */
export function AddSectionMembers({ boards, onClose }: { boards: readonly string[]; onClose: () => void }) {
  const canvas = useDocument(s => s.canvas);
  const page = useView(s => s.page);
  const items = Object.entries(readDesignSections(canvas.sections)?.items ?? {}).filter(([, s]) => pageOf(canvas, s) === page);
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    const doc = useDocument.getState();
    const view = useView.getState();
    const sections = readDesignSections(doc.canvas.sections)?.items;
    const candidate = sections && Object.hasOwn(sections, target) ? sections[target] : undefined;
    if (doc.readOnly || view.screen || !candidate || pageOf(doc.canvas, candidate) !== view.page || !boards.length) {
      setError('This section is no longer available.');
      return;
    }
    let next = doc.canvas;
    for (const path of boards) {
      const board = next.boards[path];
      const changed = board && !sectionOfBoard(next, board) ? editDesignSections(next, { kind: 'assign', id: target, path }) : undefined;
      if (!changed) {
        setError('An artboard was locked, moved to another page, removed, or already belongs to a section. Nothing was changed.');
        return;
      }
      next = changed;
    }
    doc.updateCanvas(() => next, 'Add artboards to section');
    onClose();
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}
    title="Add to section"
    description={`Add ${boards.length} selected ${boards.length === 1 ? 'artboard' : 'artboards'} to a section on this page without moving them.`}
    finalFocus={() => document.querySelector<HTMLElement>('[data-canvas-surface]')}
    footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!items.some(([id]) => id === target)} onClick={add}>Add</Button>
    </>}>
    <label className="block">Section
      <select className={fieldClass} value={items.some(([id]) => id === target) ? target : ''}
        onChange={e => { setTarget(e.target.value); setError(''); }}>
        <option value="" disabled>Select a section</option>
        {items.map(([id, item]) => <option key={id} value={id}>{item.title} ({item.x}, {item.y})</option>)}
      </select>
    </label>
    {error ? <p className="mt-3 text-[13px]" role="alert">{error}</p> : null}
  </Dialog>;
}
