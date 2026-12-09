// Regressionstests for fejl fundet i app-vurderingen + de nye funktioner. Kør efter `npm run build`.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { makeFixtures } from './fixtures.mjs';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const dir = mkdtempSync(join(tmpdir(), 'klip-reg-'));
const { parts, alone, alone2, memory } = makeFixtures(join(dir, 'fx'));
// Snapchat-agtige navne + en syntetisk chat_history.json.
const snap = {
  p1: join(dir, '2025-06-01_b~DELEN0001.mp4'),
  p2: join(dir, '2025-06-01_b~DELEN0002.mp4'),
  alone: join(dir, '2025-06-01_b~ALENE0001.mp4'),
  chat: join(dir, 'chat_history.json'),
};
copyFileSync(parts[1], snap.p1);
copyFileSync(parts[0], snap.p2);
copyFileSync(alone, snap.alone);
writeFileSync(
  snap.chat,
  JSON.stringify({
    ven_1: [{ From: 'ven_1', 'Media Type': 'VIDEO', 'Media IDs': 'b~DELEN0001 | b~DELEN0002' }],
    gruppe: [{ From: 'x', 'Conversation Title': 'Familien', 'Media IDs': 'b~ALENE0001' }],
  }),
);
const all = [...parts, alone];
// Syntetiske sider i samme opbygning som Snapchats HTML-udtræk (html/snap_history/subpage_….html).
const histRow = (sender, type, time) =>
  `<div style="background: #f2f2f2;"><span><div><div><h4 style="float: left ">${sender}</h4></div><div>` +
  `<span style="left: 50%; position: absolute; font-weight: bold; padding-top: 13px;">${type}</span></div></div>` +
  `<h6 style="color: gray;">${time} UTC</h6></span></div>`;
const histPage = (name, rows) => `<html><body><div class="rightpanel"><div style="display: flex"><h1> Snaphistorik med ${name}</h1></div>${rows.join('')}</div></body></html>`;
const hist = { fam: join(dir, 'subpage_fam.html'), ven: join(dir, 'subpage_ven.html') };
// De to dele (optaget 12:00:00) sendes samlet til Familien; de to enlige klip til ven_1.
writeFileSync(hist.fam, histPage('Familien', [histRow('mor', 'VIDEO', '2025-06-01 12:00:20'), histRow('mor', 'VIDEO', '2025-06-01 12:00:21')]));
writeFileSync(hist.ven, histPage('ven_1', [histRow('mig', 'VIDEO', '2025-06-01 12:10:30'), histRow('mig', 'VIDEO', '2025-06-01 12:20:40')]));
// En ødelagt fil 20 sek efter det enlige klip: så kan appen ikke være sikker på, at det står alene.
const broken = join(dir, 'broken.mp4');
writeFileSync(broken, 'ikke en video');
utimesSync(broken, new Date('2025-06-01T12:10:20Z'), new Date('2025-06-01T12:10:20Z'));

const server = spawn('npx', ['vite', 'preview', '--port', '4175', '--strictPort'], { stdio: 'pipe', detached: true });
await new Promise((r) => server.stdout.on('data', (d) => /4175/.test(d) && r()));
const browser = await chromium.launch();
const URL_ = 'http://localhost:4175/?debug';
let failures = 0;

async function load(page, files, n = files.length) {
  await page.setInputFiles('input[type=file]', files);
  await page.waitForFunction((n) => window.klipsamler?.clips.length === n && window.klipsamler.clips.every((c) => c.status !== 'loading'), n, { timeout: 60000 });
  await page.waitForTimeout(400);
}
const checkAll = (page) => page.getByRole('button', { name: 'Vælg alle viste' }).click();
const chipCount = async (page, name) => Number((await page.locator('.chip', { hasText: new RegExp('^' + name) }).first().innerText()).match(/\d+/)?.[0] ?? -1);
const clipsOf = (page) => page.evaluate(() => window.klipsamler.clips.map((c) => ({ name: c.name, trimStart: c.trimStart, trimEnd: c.trimEnd, title: c.title, included: c.included })));

async function test(name, fn, opts = {}) {
  const { one, ...ctxOpts } = opts;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...ctxOpts });
  // one: brugeren har valgt "Én samlet video" (så spørges der om enkeltklip).
  if (one) await ctx.addInitScript(() => localStorage.setItem('klipsamler:outputMode', 'one'));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(URL_);
    await fn(page, ctx);
    assert.deepEqual(errors, [], 'ingen fejl i konsollen');
    console.log('✓', name);
  } catch (e) {
    failures++;
    console.log('✗', name, '\n ', e.message.split('\n').slice(0, 4).join('\n  '));
  } finally {
    await ctx.close();
  }
}

await test('Slut-feltet kan tømmes og skrives i', async (page) => {
  await load(page, all);
  const end = page.locator('.inspector input[aria-label^="Slut i"]');
  await end.click();
  await end.fill('');
  assert.equal(await end.inputValue(), '', 'feltet må ikke springe til 0,05 mens det er tomt');
  await end.fill('2,5');
  await end.press('Enter');
  const sel = await page.evaluate(() => window.klipsamler.clips.find((c) => c.trimEnd != null)?.trimEnd);
  assert.equal(sel, 2.5);
  await end.click();
  await end.fill('1');
  await end.press('Escape');
  assert.equal(await end.inputValue(), '2.5', 'Escape fortryder');
});

await test('Gamle eksportresultater fjernes, når man retter noget', async (page) => {
  await load(page, all);
  await checkAll(page);
  await page.getByRole('button', { name: 'Nej, med i videoen' }).click();
  await page.locator('.entry', { hasText: '2 klip' }).click();
  await page.getByRole('button', { name: 'Eksportér kun denne' }).click();
  await page.getByRole('button', { name: 'Eksportér', exact: true }).click();
  await page.waitForSelector('.result-card', { timeout: 300000 });
  await page.getByRole('button', { name: /Tilbage/ }).first().click();
  await page.locator('.inspector .row-toggle input').first().click();
  await page.getByRole('button', { name: 'Videre til eksport' }).click();
  assert.equal(await page.locator('.result-card').count(), 0);
}, { one: true });

await test('"Eksportér kun denne" gælder ikke længere efter Tilbage + trin-knappen', async (page) => {
  await load(page, all);
  await checkAll(page);
  await page.locator('.entry', { hasText: '2 klip' }).click();
  await page.getByRole('button', { name: 'Eksportér kun denne' }).click();
  assert.ok(await page.getByText('Eksportér hele samlingen i stedet').isVisible());
  await page.getByRole('button', { name: /Tilbage/ }).first().click();
  await page.locator('.stepper button', { hasText: 'Eksportér' }).click();
  assert.equal(await page.getByText('Eksportér hele samlingen i stedet').count(), 0);
});

await test('Valget "hver for sig" bevares ved en ny import', async (page) => {
  await load(page, parts.concat(alone));
  await page.getByRole('button', { name: 'Ja, hver for sig' }).click();
  assert.equal(await page.locator('.single').count(), 1);
  // (en kopi med samme tidsstempel ville høre til samme optagelse efter 15-sekunders-reglen)
  await load(page, [alone2], 4);
  assert.equal(await page.locator('.side-ask').count(), 0, 'spørger ikke igen');
  assert.ok((await page.locator('.single').count()) >= 1, 'stadig hver for sig');
}, { one: true });

await test('Mellemrum på en knap trykker på knappen', async (page) => {
  await load(page, all);
  const before = await page.locator('.player-title h2').innerText();
  await page.getByRole('button', { name: 'Næste optagelse' }).focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(200);
  assert.notEqual(await page.locator('.player-title h2').innerText(), before);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('video')].some((v) => !v.paused)), false);
});

await test('Forhåndsvis hele videoen på eksport-trinnet', async (page) => {
  await load(page, all);
  await checkAll(page);
  await page.getByRole('button', { name: 'Videre til eksport' }).click();
  await page.getByRole('button', { name: /Afspil hele videoen/ }).click();
  assert.ok(await page.locator('.export-preview .timeline .block').count() >= 2);
});

await test('Hver optagelse for sig er standard og giver én ZIP med navngivne filer', async (page) => {
  await load(page, all);
  await checkAll(page);
  assert.equal(await page.locator('.side-ask').count(), 0, 'spørger ikke om enkeltklip, når alt alligevel bliver separate videoer');
  await page.locator('.entry', { hasText: '2 klip' }).click();
  await page.locator('.title-btn').click();
  await page.locator('.title-input').fill('???');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Videre til eksport' }).click();
  assert.equal(await page.getByRole('radio', { name: /Hver for sig/ }).getAttribute('aria-checked'), 'true');
  await page.getByRole('button', { name: 'Eksportér', exact: true }).click();
  await page.waitForSelector('.file-list', { timeout: 300000 });
  const names = await page.locator('.file-list li span:nth-child(2)').allInnerTexts();
  assert.equal(names.length, 2, 'optagelsen + det enlige klip');
  assert.equal(await page.locator('.result-card').count(), 1, 'alt i én ZIP');
  assert.ok(names.every((n) => /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.mp4$/.test(n)), `navne: ${names}`);
});

await test('Rettelser huskes ved genindlæsning', async (page) => {
  await load(page, all);
  await page.locator('.title-btn').click();
  await page.locator('.title-input').fill('Hunden');
  await page.keyboard.press('Enter');
  const start = page.locator('.inspector input[aria-label^="Start i"]');
  await start.fill('0.5');
  await start.press('Enter');
  await page.waitForTimeout(700);
  page.once('dialog', (d) => d.accept());
  await page.reload();
  await load(page, all);
  const c = await clipsOf(page);
  assert.ok(c.some((x) => x.title === 'Hunden'), 'navn');
  assert.ok(c.some((x) => x.trimStart === 0.5), 'beskæring');
});

await test('Samtaler fra chat_history.json', async (page) => {
  await load(page, [snap.p1, snap.p2, snap.alone, snap.chat], 3);
  const options = await page.locator('.conv-select option').allInnerTexts();
  assert.deepEqual(options, ['Alle samtaler', 'ven_1 (2)', 'Familien (1)']);
  await page.locator('.conv-select select').selectOption('Familien');
  await checkAll(page);
  assert.equal(await page.locator('.entry').count() + (await page.locator('.single').count()), 1);
  await page.getByRole('button', { name: 'Videre til eksport' }).click();
  assert.ok(await page.getByText('Samtale: Familien').first().isVisible());
});

await test('Samtaler fra Snapchats HTML-historik (på tidspunkt), også når historikken kommer bagefter', async (page) => {
  await load(page, [...parts, alone, alone2]);
  assert.equal(await page.locator('.conv-select').count(), 0);
  await page.setInputFiles('input[type=file]', [hist.fam, hist.ven]);
  await page.locator('.conv-select').waitFor();
  const options = await page.locator('.conv-select option').allInnerTexts();
  assert.deepEqual(options, ['Alle samtaler', 'Familien (2)', 'ven_1 (2)']);
  assert.ok(await page.getByText(/2 samtaler med 4 sendte videoer/).isVisible());
  // Sendt som én snap hver: de enlige klip er sikre enkeltklip, også uden billedanalysen.
  await page.locator('.conv-select select').selectOption('ven_1');
  assert.equal(await chipCount(page, 'Tjek'), 0);
  await page.locator('.conv-select select').selectOption('Familien');
  await page.locator('.entry').first().click();
  assert.ok(await page.locator('.meta').getByText('sendt af mor').isVisible());
});

await test('Telefon: samtalevalget står øverst, ikke kun i sidepanelet', async (page) => {
  await load(page, [...parts, alone, alone2, hist.fam, hist.ven], 4);
  await page.locator('.conv-top').waitFor();
  assert.ok((await page.locator('.conv-top').boundingBox()).y < 400);
  await page.locator('.conv-top select').selectOption('ven_1');
  assert.equal(await page.locator('.conv-top select').inputValue(), 'ven_1');
}, { ...devices['iPhone 13'] });

await test('Historik uden match giver besked i stedet for ingenting', async (page) => {
  await load(page, [alone, hist.fam], 1);
  await page.getByText(/ingen af klippene passer i tid/).waitFor();
});

await test('Et "tjek"-klip kan bekræftes som enkeltklip', async (page) => {
  await load(page, [...all, broken]);
  const chip = page.locator('.chip', { hasText: 'Tjek' });
  assert.match(await chip.innerText(), /1/);
  await chip.click();
  await page.getByRole('button', { name: 'Det står alene' }).click();
  assert.match(await chip.innerText(), /0/);
  assert.ok(await page.locator('.side-ask').isVisible(), 'kan nu eksporteres hver for sig');
}, { one: true });

await test('Intet er valgt fra start, og Ikke valgt viser hvor langt man er', async (page) => {
  await load(page, all);
  assert.equal(await chipCount(page, 'Ikke valgt'), 2);
  assert.equal(await chipCount(page, 'Valgt'), 0);
  await page.locator('.chip', { hasText: 'Ikke valgt' }).click();
  await page.locator('.entry-row .check').first().click();
  assert.equal(await chipCount(page, 'Ikke valgt'), 1);
  assert.equal(await page.locator('.entry-row').count(), 1, 'den valgte forsvinder fra "Ikke valgt"');
  await page.locator('.entry-row .check').first().click();
  assert.ok(await page.getByText('Du har været hele listen igennem.').isVisible());
  await page.getByRole('button', { name: 'Videre til eksport' }).click();
  assert.ok(await page.getByText(/Du får 2 videoer/).isVisible());
});

await test('Klip over 10,5 sek er minder', async (page) => {
  await load(page, [...all, memory]);
  assert.equal(await chipCount(page, 'Minder'), 1);
  assert.ok(await page.locator('.entry-row', { hasText: 'minde' }).isVisible());
  assert.equal(await chipCount(page, 'Ikke valgt'), 2, 'minder tæller ikke med som "mangler"');
});

await test('Krydset fjerner fra listen, kan fortrydes og huskes ved næste import', async (page) => {
  await load(page, all);
  const before = await page.locator('.entry-row').count();
  await page.locator('.entry-row').first().hover();
  await page.locator('.entry-row .drop').first().click();
  assert.equal(await page.locator('.entry-row').count(), before - 1);
  await page.getByRole('button', { name: 'Fortryd' }).click();
  assert.equal(await page.locator('.entry-row').count(), before);
  await page.locator('.entry-row').first().hover();
  await page.locator('.entry-row .drop').first().click();
  const left = await page.evaluate(() => window.klipsamler.clips.length);
  page.once('dialog', (d) => d.accept());
  await page.reload();
  await load(page, all, left);
  assert.ok(await page.getByText(/du har fjernet før, er sprunget over/).isVisible());
});

await test('Telefon: bundbjælke og trykflader på mindst 44 px', async (page) => {
  await load(page, all);
  assert.ok(await page.locator('.mobile-bar').getByRole('button', { name: /Videre til eksport/ }).isVisible());
  const ask = await page.locator('.side-ask').boundingBox();
  assert.ok(ask && ask.y < 664, 'spørgsmålet om enkeltklip er synligt uden at scrolle');
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('.round.small, .chip, .step, .icon-btn, .btn')]
      .filter((e) => e.offsetParent && !e.disabled)
      .map((e) => [e.innerText.trim() || e.getAttribute('aria-label'), e.getBoundingClientRect().height])
      .filter(([, h]) => h < 44),
  );
  assert.deepEqual(small, []);
}, { ...devices['iPhone 13'], one: true });

await test('"Fjern dem" fjerner kun klip, der er importeret før – og aldrig dem alle', async (page) => {
  await load(page, parts);
  await page.reload();
  // Kun de samme klip igen: intet at fjerne, og man bliver på gennemse-trinnet.
  await load(page, parts);
  await page.getByText(/Alle 2 klip er importeret før/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Fjern dem' }).count(), 0);
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  await page.reload();
  // Gamle og nye blandet: de gamle fjernes, de nye bliver.
  await page.setInputFiles('input[type=file]', [...parts, alone]);
  await page.getByRole('button', { name: 'Fjern dem' }).click();
  await page.waitForFunction(() => window.klipsamler?.clips.length === 1 && window.klipsamler.clips[0].status !== 'loading', null, { timeout: 60000 });
  assert.equal((await clipsOf(page))[0].name, 'alene.mp4');
  assert.ok(await page.getByRole('button', { name: 'Vælg alle viste' }).isVisible(), 'stadig på gennemse-trinnet');
});

await browser.close();
process.kill(-server.pid);
console.log(failures ? `${failures} fejlede` : 'Alle regressionstests bestået');
process.exit(failures ? 1 : 0);
