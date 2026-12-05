import { describe, expect, it } from 'vitest';
import { conversationFor, parseChatHistory } from '../chat';

// Syntetisk eksempel i det nyere format (samtale → liste af beskeder).
const json = JSON.stringify({
  ven_123: [
    { From: 'ven_123', 'Media Type': 'VIDEO', 'Conversation Title': null, 'Media IDs': 'b~EiASFXhvN3abc | b~QQQQQQQQ1' },
    { From: 'mig', 'Media Type': 'TEXT', Content: 'hej' },
  ],
  'gruppe-uuid': [{ From: 'x', 'Conversation Title': 'Familien', 'Media IDs': 'media170787ED-CE44-4F' }],
});

describe('parseChatHistory', () => {
  it('kobler medie-ID til samtale, og bruger gruppenavnet når der er et', () => {
    const idx = parseChatHistory(json);
    expect(idx.get('b~EiASFXhvN3abc')).toBe('ven_123');
    expect(idx.get('b~QQQQQQQQ1')).toBe('ven_123');
    expect(idx.get('media170787ED-CE44-4F')).toBe('Familien');
  });
  it('tåler ugyldig JSON', () => expect(parseChatHistory('{ikke json').size).toBe(0));
});

describe('conversationFor', () => {
  const idx = parseChatHistory(json);
  it('finder samtalen ud fra Snapchat-filnavnet', () => {
    expect(conversationFor('2025-09-12_b~EiASFXhvN3abc.mp4', idx)).toBe('ven_123');
    expect(conversationFor('2025-09-06_media170787ED-CE44-4F.mp4', idx)).toBe('Familien');
  });
  it('null uden match', () => expect(conversationFor('2025-09-12_b~ukendt999.mp4', idx)).toBeNull());
});
