import { describe, expect, it } from 'vitest';
import { arrangeByRecording, continuityScore, findLinks, isMemory, isSurelyAlone } from '../continuity';
import { clip, sig, timeOf } from './helpers';

describe('continuityScore', () => {
  it('er lav når B starter, hvor A slutter', () => {
    expect(continuityScore(clip({ sig: sig(10, 100) }), clip({ sig: sig(102, 50) }))).toBeLessThan(0.95);
  });
  it('er høj ved et klart skift i billedet', () => {
    expect(continuityScore(clip({ sig: sig(10, 100) }), clip({ sig: sig(200, 50) }))).toBeGreaterThan(1.5);
  });
  it('er null uden signatur', () => {
    expect(continuityScore(clip(), clip({ sig: sig(1, 1) }))).toBeNull();
  });
});

describe('findLinks + arrangeByRecording', () => {
  it('sætter tre dele af en optagelse i rigtig rækkefølge, også når tidsstemplerne er ens og rækkefølgen blandet', () => {
    const a = clip({ id: 'a', t: 0, sig: sig(10, 100) });
    const b = clip({ id: 'b', t: 0, sig: sig(100, 150) });
    const c = clip({ id: 'c', t: 0, sig: sig(150, 30) });
    const links = findLinks([c, a, b], timeOf);
    expect(links.get('a')).toBe('b');
    expect(links.get('b')).toBe('c');
    expect(arrangeByRecording([c, b, a], links, timeOf).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('linker ikke klip der ligger mere end 10 sek fra hinanden', () => {
    const a = clip({ id: 'a', t: 0, sig: sig(10, 100) });
    const b = clip({ id: 'b', t: 11_000, sig: sig(100, 150) });
    expect(findLinks([a, b], timeOf).size).toBe(0);
  });

  it('laver aldrig ringe', () => {
    const a = clip({ id: 'a', t: 0, sig: sig(100, 100) });
    const b = clip({ id: 'b', t: 0, sig: sig(100, 100) });
    const links = findLinks([a, b], timeOf);
    expect(links.size).toBe(1);
  });

  it('mister ingen klip, heller ikke dem uden signatur', () => {
    const list = [clip({ id: 'x', t: 5 }), clip({ id: 'y', t: 1, sig: sig(1, 1) })];
    expect(arrangeByRecording(list, findLinks(list, timeOf), timeOf).map((c) => c.id).sort()).toEqual(['x', 'y']);
  });
});

describe('isSurelyAlone', () => {
  it('er sand når alle naboer inden for et minut klart ikke passer', () => {
    const s = clip({ t: 0, sig: sig(10, 10) });
    const o = clip({ t: 30_000, sig: sig(200, 200) });
    expect(isSurelyAlone(s, [s, o], timeOf)).toBe(true);
  });
  it('er falsk når en nabo mangler signatur', () => {
    const s = clip({ t: 0, sig: sig(10, 10) });
    const o = clip({ t: 30_000 });
    expect(isSurelyAlone(s, [s, o], timeOf)).toBe(false);
  });
  it('er falsk i gråzonen mellem 0,95 og 1,5', () => {
    const s = clip({ t: 0, sig: sig(10, 10) });
    const o = clip({ t: 0, sig: sig(15, 15) }); // 5/4 = 1,25
    expect(isSurelyAlone(s, [s, o], timeOf)).toBe(false);
  });
  it('ignorerer klip mere end et minut væk', () => {
    const s = clip({ t: 0, sig: sig(10, 10) });
    const far = clip({ t: 61_000 });
    expect(isSurelyAlone(s, [s, far], timeOf)).toBe(true);
  });
  it('er falsk uden egen signatur', () => {
    const s = clip({ t: 0 });
    expect(isSurelyAlone(s, [s], timeOf)).toBe(false);
  });
});

describe('minder (klip over 10,5 sek)', () => {
  it('Snapchat-dele på ca. 10 sek er ikke minder, længere klip er', () => {
    expect(isMemory(clip({ duration: 10.007 }))).toBe(false);
    expect(isMemory(clip({ duration: 10.1 }))).toBe(false);
    expect(isMemory(clip({ duration: 12 }))).toBe(true);
  });
  it('kobles aldrig sammen med andre klip', () => {
    const m = clip({ id: 'm', t: 0, duration: 30, sig: sig(10, 100) });
    const b = clip({ id: 'b', t: 0, sig: sig(100, 150) });
    expect(findLinks([m, b], timeOf).size).toBe(0);
  });
  it('tæller ikke som nabo, når et enkeltklip vurderes', () => {
    const s = clip({ t: 0, sig: sig(10, 10) });
    const m = clip({ t: 5_000, duration: 30 }); // uden signatur, men et minde
    expect(isSurelyAlone(s, [s, m], timeOf)).toBe(true);
  });
});
