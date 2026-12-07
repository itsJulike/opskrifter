import { describe, expect, it } from 'vitest';
import { createZip, extractEntry, extractVideosFromZip, listZip } from '../zip';

const file = (_name: string, text: string) => new Blob([new TextEncoder().encode(text)]);

describe('createZip → listZip/extractEntry', () => {
  it('kan læses igen med samme navne, størrelser og indhold', async () => {
    const mtime = new Date(2025, 8, 6, 16, 31, 28).getTime();
    const zip = await createZip([
      { name: '2025-09-06_16-31-28 Hunden i haven.mp4', blob: file('a', 'AAAA'), mtime },
      { name: 'æøå.mp4', blob: file('b', 'hej verden'), mtime },
    ]);
    const entries = await listZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['2025-09-06_16-31-28 Hunden i haven.mp4', 'æøå.mp4']);
    expect(entries.map((e) => e.size)).toEqual([4, 10]);
    expect(entries[0].modified).toBe(mtime);
    const out = await extractEntry(zip, entries[1]);
    expect(await out.text()).toBe('hej verden');
  });

  it('CRC32 stemmer med standardværdien for "123456789"', async () => {
    const zip = await createZip([{ name: 'x.mp4', blob: file('x', '123456789'), mtime: Date.now() }]);
    const v = new DataView(await zip.arrayBuffer());
    expect(v.getUint32(14, true)).toBe(0xcbf43926);
  });

  it('extractVideosFromZip springer ikke-videoer og __MACOSX over', async () => {
    const zip = await createZip([
      { name: 'a.mp4', blob: file('a', '1'), mtime: Date.now() },
      { name: 'b.jpg', blob: file('b', '2'), mtime: Date.now() },
      { name: '__MACOSX/._a.mp4', blob: file('c', '3'), mtime: Date.now() },
    ]);
    const res = await extractVideosFromZip(new File([zip], 'udtraek.zip'), () => {});
    expect(res.videos.map((v) => v.name)).toEqual(['a.mp4']);
    expect(res.skippedOther).toBe(2);
    expect(res.errors).toEqual([]);
  });
  it('extractVideosFromZip tager snap- og chathistorikkens HTML-sider med', async () => {
    const zip = await createZip([
      { name: 'html/snap_history/subpage_x.html', blob: file('a', '<h1>Snaphistorik med X</h1>'), mtime: Date.now() },
      { name: 'html/chat_history/subpage_y.html', blob: file('b', 'chat'), mtime: Date.now() },
      { name: 'html/faq.html', blob: file('c', 'faq'), mtime: Date.now() },
      { name: 'chat_media/2025-01-01_b~x.mp4', blob: file('d', '1'), mtime: Date.now() },
    ]);
    const res = await extractVideosFromZip(new File([zip], 'udtraek.zip'), () => {});
    expect(res.historyPages).toEqual(['<h1>Snaphistorik med X</h1>', 'chat']);
    expect(res.videos).toHaveLength(1);
  });
});
