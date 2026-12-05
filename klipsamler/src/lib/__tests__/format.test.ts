import { describe, expect, it } from 'vitest';
import { formatDuration, formatGap, trimmedDuration, clipDate } from '../format';
import { dateFromFilename } from '../metadata';
import { safeName, stampOf, withTitle } from '../names';
import { clip } from './helpers';

describe('formatDuration', () => {
  it.each([
    [0, '0:00'],
    [65.4, '1:05'],
    [3725, '1:02:05'],
    [null, '–'],
    [5.99, '0:06'],
    [59.6, '1:00'],
  ])('%s → %s', (s, out) => expect(formatDuration(s)).toBe(out));
  it('med hundrededele', () => expect(formatDuration(2.5, true)).toBe('0:02.50'));
});

describe('formatGap', () => {
  it.each([
    [45_000, '45 sek'],
    [12 * 60_000, '12 min'],
    [125 * 60_000, '2 t 5 min'],
    [3 * 86_400_000, '3 dage'],
  ])('%s ms → %s', (ms, out) => expect(formatGap(ms)).toBe(out));
});

describe('trimmedDuration', () => {
  it('trækker trim fra', () => expect(trimmedDuration(clip({ duration: 10, trimStart: 2, trimEnd: 7 }))).toBe(5));
  it('er 0 uden varighed', () => expect(trimmedDuration(clip({ duration: null }))).toBe(0));
});

describe('clipDate', () => {
  it('foretrækker metadata i auto', () => {
    const c = clip({ dates: { metadata: 5, filename: 9 } });
    expect(clipDate(c, 'auto')).toEqual({ ms: 5, source: 'metadata' });
    expect(clipDate(c, 'filename')).toEqual({ ms: 9, source: 'filename' });
  });
});

describe('dateFromFilename', () => {
  it('læser fuldt tidsstempel', () => {
    expect(dateFromFilename('2024-05-12_13-45-10.mp4')).toBe(new Date(2024, 4, 12, 13, 45, 10).getTime());
  });
  it('Snapchat-navn med kun dato bruger tid fra samme dag', () => {
    const same = new Date(2024, 4, 12, 18, 0, 0).getTime();
    expect(dateFromFilename('2024-05-12_b~abc.mp4', same)).toBe(same);
    expect(dateFromFilename('2024-05-12_b~abc.mp4')).toBe(new Date(2024, 4, 12, 12).getTime());
  });
  it('unix-millisekunder', () => expect(dateFromFilename('video_1715512345678.mp4')).toBe(1715512345678));
  it('null uden dato', () => expect(dateFromFilename('IMG_0042.mp4')).toBeNull());
});

describe('filnavne', () => {
  it('stampOf', () => expect(stampOf(new Date(2025, 8, 6, 16, 31, 28).getTime())).toBe('2025-09-06_16-31-28'));
  it('safeName fjerner ulovlige tegn', () => expect(safeName('Tur: hav/strand?')).toBe('Tur hav strand'));
  // Regression: et navn af kun ulovlige tegn gav før et tomt filnavn (".mp4" / "<tid> .mp4").
  it('withTitle bruger kun navnet, hvis der er noget tilbage efter rensning', () => {
    expect(withTitle('2025-09-06_16-31-28', '???')).toBe('2025-09-06_16-31-28');
    expect(withTitle('2025-09-06_16-31-28', '  ')).toBe('2025-09-06_16-31-28');
    expect(withTitle('2025-09-06_16-31-28', 'Hunden/i haven')).toBe('2025-09-06_16-31-28 Hunden i haven');
  });
});
