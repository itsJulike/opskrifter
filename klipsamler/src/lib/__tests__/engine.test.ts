import { describe, expect, it } from 'vitest';
import { autoShortSide, targetSize } from '../engine';
import { clip, settings } from './helpers';

describe('autoShortSide', () => {
  it('480 for Snapchat-klip', () => expect(autoShortSide([clip({ width: 480, height: 854 })])).toBe(480));
  it('720 for større klip', () => expect(autoShortSide([clip({ width: 1080, height: 1920 })])).toBe(720));
  it('720 uden kendte størrelser', () => expect(autoShortSide([clip({ width: null, height: null })])).toBe(720));
});

describe('targetSize', () => {
  it('bruger klippenes eget forhold (høje 9:19-klip), så der ikke kommer sorte kanter', () => {
    expect(targetSize([clip({ width: 480, height: 1012 })], settings())).toEqual({ w: 480, h: 1012 });
  });
  it('flertallet bestemmer retningen, vægtet efter varighed for forholdet', () => {
    const s = targetSize(
      [clip({ width: 480, height: 854, duration: 30 }), clip({ width: 480, height: 1040, duration: 5 }), clip({ width: 854, height: 480 })],
      settings(),
    );
    expect(s).toEqual({ w: 480, h: 854 });
  });
  it('fast retning bruger 16:9', () => {
    expect(targetSize([clip({ width: 480, height: 1012 })], settings({ orientation: 'portrait', shortSide: 720 }))).toEqual({ w: 720, h: 1280 });
  });
  it('kvadrat', () => expect(targetSize([clip()], settings({ orientation: 'square', shortSide: 1080 }))).toEqual({ w: 1080, h: 1080 }));
  it('giver altid lige mål (krav fra libx264)', () => {
    const { w, h } = targetSize([clip({ width: 481, height: 1001 })], settings());
    expect(w % 2).toBe(0);
    expect(h % 2).toBe(0);
  });
});
