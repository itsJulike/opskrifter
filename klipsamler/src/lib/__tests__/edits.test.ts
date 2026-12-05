import { beforeEach, describe, expect, it } from 'vitest';
import { applyEdit, linkKeys, loadEdits, saveEdits } from '../edits';
import { clip } from './helpers';

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});

describe('gemte rettelser', () => {
  it('gemmer kun afvigelser og sætter dem på igen ved ny import', () => {
    const a = clip({ id: 'a', name: 'a.mp4', size: 10, title: 'Tur', trimStart: 1.5, trimEnd: 4 });
    const b = clip({ id: 'b', name: 'b.mp4', size: 20, included: false });
    const c = clip({ id: 'c', name: 'c.mp4', size: 30 });
    saveEdits([a, b, c], new Set(['c']), new Set(['a|b']), new Set());
    const stored = loadEdits();
    expect(Object.keys(stored.clips).sort()).toEqual(['a.mp4|10', 'b.mp4|20', 'c.mp4|30']);

    const a2 = applyEdit(clip({ id: 'x', name: 'a.mp4', size: 10 }), stored.clips['a.mp4|10']);
    expect([a2.title, a2.trimStart, a2.trimEnd]).toEqual(['Tur', 1.5, 4]);
    expect(applyEdit(clip({ name: 'b.mp4', size: 20 }), stored.clips['b.mp4|20']).included).toBe(false);
    expect(stored.clips['c.mp4|30'].alone).toBe(true);

    const fresh = [clip({ id: 'n1', name: 'a.mp4', size: 10 }), clip({ id: 'n2', name: 'b.mp4', size: 20 })];
    expect(linkKeys(stored.joins, fresh)).toEqual(['n1|n2']);
  });

  it('fjerner en rettelse, når klippet er tilbage ved standard', () => {
    const a = clip({ id: 'a', name: 'a.mp4', size: 10, title: 'Tur' });
    saveEdits([a], new Set(), new Set(), new Set());
    saveEdits([{ ...a, title: undefined }], new Set(), new Set(), new Set());
    expect(loadEdits().clips).toEqual({});
  });
});
