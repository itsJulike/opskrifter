import { describe, expect, it } from 'vitest';
import { buildBursts, matchClips, parseHistoryPage, sameSending } from '../snaphistory';
import { findLinks } from '../continuity';
import { clip, sig, timeOf } from './helpers';

// Syntetiske sider i samme opbygning som Snapchats HTML-udtræk (navnene er opdigtede).
const row = (sender: string, type: string, time: string, saved = false) =>
  `<div style="background: #f2f2f2; border-radius: 7px;"><span><div style="display: flex;"><div style="display: flex;">` +
  (saved ? '<button class="saved">Saved</button>' : '') +
  `<h4 style="float: left ">${sender}</h4></div><div><svg width="24" class="icons"><path d="M1 2"/></svg>` +
  `<span style="transform: translate(145px, 10px); left: 50%; position: absolute; font-weight: bold; padding-top: 13px;">${type}</span></div></div>` +
  `<hr style='margin-top:-1em'><p>tekst</p><h6 style="color: gray;">${time} UTC</h6></span></div>`;
const page = (h1: string, rows: string[]) =>
  `<html><body><div class="leftpanel"><ul><li><a href="faq.html">FAQ</a></li></ul></div><div class="rightpanel"><div style="display: flex"><h1> ${h1}</h1></div>${rows.join('')}</div></body></html>`;

const familie = page('Snaphistorik med Familien &amp; co ❤️', [
  row('far', 'VIDEO', '2026-05-01 12:00:32'), // én optagelse på tre snaps, sendt samtidig
  row('far', 'VIDEO', '2026-05-01 12:00:32'),
  row('far', 'VIDEO', '2026-05-01 12:00:33'),
  row('far', 'VIDEO', '2026-05-01 12:00:45'), // en ny afsendelse 12 sek senere
  row('mig', 'IMAGE', '2026-05-01 13:00:00'), // billeder er ikke klip
  row('mig', 'VIDEO', '2026-05-02 09:00:05'),
]);
const ven = page('Chathistorik med ven_1', [row('mig', 'MEDIA', '2026-05-02 09:00:07', true), row('ven_1', 'TEXT', '2026-05-02 09:01:00')]);
const unavngiven = page('Snaphistorik med ', [row('mig', 'VIDEO', '2026-05-03 10:00:00'), row('anna', 'VIDEO', '2026-05-03 11:00:00'), row('bo', 'VIDEO', '2026-05-03 12:00:00')]);
const at = (s: string) => Date.parse(`${s}Z`);

describe('parseHistoryPage', () => {
  it('læser samtalenavn, afsender og tid (UTC) for videoer og medier', () => {
    const p = parseHistoryPage(familie)!;
    expect(p.title).toBe('Familien & co ❤️');
    expect(p.events).toHaveLength(5);
    expect(p.events[0]).toEqual({ conv: 'Familien & co ❤️', sender: 'far', ms: at('2026-05-01T12:00:32') });
    expect(parseHistoryPage(ven)!.events).toEqual([{ conv: 'ven_1', sender: 'mig', ms: at('2026-05-02T09:00:07') }]);
  });
  it('null for andre sider (fx forsiden)', () => expect(parseHistoryPage('<h1>Metadata om Snaphistorik</h1>')).toBeNull());
});

describe('buildBursts', () => {
  const pages = [familie, ven, unavngiven].map((h) => parseHistoryPage(h)!);
  const bursts = buildBursts(pages);
  it('samler snaps sendt inden for 3 sek til én afsendelse', () => {
    const fam = bursts.filter((b) => b.conv === 'Familien & co ❤️' && b.sender === 'far');
    expect(fam.map((b) => b.count)).toEqual([3, 1]);
  });
  it('navngiver grupper uden navn efter deltagerne, uden dig selv', () => {
    expect(bursts.some((b) => b.conv === 'Gruppe: anna, bo')).toBe(true);
  });
});

describe('matchClips', () => {
  const bursts = buildBursts([familie, ven].map((h) => parseHistoryPage(h)!));
  const m = matchClips(
    [
      { id: 'a', ms: at('2026-05-01T12:00:00') }, // optaget, sendt 32 sek senere
      { id: 'b', ms: at('2026-05-01T12:00:10') },
      { id: 'c', ms: at('2026-05-01T12:00:40') }, // den næste afsendelse
      { id: 'd', ms: at('2026-05-02T09:00:00') }, // sendt til to samtaler på én gang
      { id: 'e', ms: at('2026-07-01T09:00:00') }, // ingen afsendelse i nærheden
      { id: 'f', ms: 0, dayOnly: '2026-05-01' }, // kun datoen: kun Familien sendte videoer den dag
    ],
    bursts,
  );
  it('kobler klip til den nærmeste afsendelse efter optagelsen', () => {
    expect(m.get('a')).toMatchObject({ convs: ['Familien & co ❤️'], sender: 'far', how: 'time' });
    expect(sameSending(m, 'a', 'b')).toBe(true);
    expect(sameSending(m, 'b', 'c')).toBe(false);
    expect(m.get('c')!.burst!.count).toBe(1);
  });
  it('samme snap sendt til flere samtaler hører til dem alle', () => {
    expect(m.get('d')!.convs.sort()).toEqual(['Familien & co ❤️', 'ven_1']);
  });
  it('intet match uden afsendelse i nærheden', () => expect(m.has('e')).toBe(false));
  it('med kun datoen gættes samtalen, når der kun er én den dag', () => {
    expect(m.get('f')).toMatchObject({ convs: ['Familien & co ❤️'], how: 'day', burst: null });
    expect(sameSending(m, 'f', 'a')).toBeNull();
  });
});

describe('findLinks med historik', () => {
  it('to afsendelser med få sekunder imellem er to optagelser; samme afsendelse er én', () => {
    const a = clip({ id: 'a', t: 0, sig: sig(10, 10) });
    const b = clip({ id: 'b', t: 8_000, sig: sig(200, 200) });
    const c = clip({ id: 'c', t: 30_000, sig: sig(50, 50) }); // 22 sek efter b, men samme afsendelse
    const send: Record<string, number> = { a: 1, b: 2, c: 2 };
    const links = findLinks([a, b, c], timeOf, (x, y) => send[x] === send[y]);
    expect([...links]).toEqual([['b', 'c']]);
    expect([...findLinks([a, b, c], timeOf)]).toEqual([['a', 'b']]);
  });
});
