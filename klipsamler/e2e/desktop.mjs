// Test af pc-appen (Electron). Kør efter `npm run build`. På Linux uden skærm: xvfb-run -a node e2e/desktop.mjs
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { makeFixtures } from './fixtures.mjs';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright');
const electronPath = require('electron');
const ffmpeg = require('ffmpeg-static');

const dir = mkdtempSync(join(tmpdir(), 'klip-desk-'));
const { parts, alone, memory } = makeFixtures(join(dir, 'fx'));
const durationOf = (file) => {
  let log = '';
  try {
    execFileSync(ffmpeg, ['-hide_banner', '-i', file], { stdio: 'pipe' });
  } catch (e) {
    log = String(e.stderr);
  }
  const m = log.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
};

let failures = 0;
async function test(name, fn) {
  const out = mkdtempSync(join(dir, 'ud-'));
  const app = await _electron.launch({
    // KLIPSAMLER_APP = sti til en færdigpakket app (tester pakningen); ellers kører projektet direkte.
    executablePath: process.env.KLIPSAMLER_APP || electronPath,
    // Ny, tom profil til hver test, så gemte valg fra en tidligere kørsel ikke spiller ind.
    args: [...(process.env.KLIPSAMLER_APP ? [] : ['.']), '--no-sandbox', `--user-data-dir=${mkdtempSync(join(dir, 'profil-'))}`],
    env: { ...process.env, KLIPSAMLER_TEST: '1', KLIPSAMLER_OUTDIR: out },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.waitForSelector('input[type=file]', { state: 'attached' });
    await fn(page, out, app);
    assert.deepEqual(errors, []);
    console.log(`✓ ${name}`);
  } catch (e) {
    failures++;
    console.log(`✗ ${name}\n  ${String(e.message).split('\n').slice(0, 6).join('\n  ')}`);
    await page.screenshot({ path: join(dir, `fejl-${failures}.png`) }).catch(() => {});
  } finally {
    // Siden beder om at blive, når der er klip indlæst: luk appen direkte i stedet for at vente på dialogen.
    const closed = app.waitForEvent('close').catch(() => {});
    await app.evaluate(({ app: a }) => setTimeout(() => a.exit(0), 50)).catch(() => {});
    await closed;
  }
}

async function load(page, files) {
  await page.setInputFiles('input[type=file]', files);
  await page.waitForFunction((n) => window.klipsamler?.clips.length === n && window.klipsamler.clips.every((c) => c.status !== 'loading'), files.length, { timeout: 60000 });
  await page.waitForTimeout(400);
}
async function exportAll(page) {
  await page.getByRole('button', { name: 'Vælg alle viste' }).click();
  await page.locator('.stepper button', { hasText: 'Eksportér' }).click();
  await page.getByRole('button', { name: 'Eksportér', exact: true }).click();
  await page.getByRole('button', { name: 'Åbn mappen' }).waitFor({ timeout: 120000 });
}
const savedIn = (out) => {
  const sub = readdirSync(out);
  assert.equal(sub.length, 1, 'én mappe pr. eksport');
  const folder = join(out, sub[0]);
  return { folder, files: readdirSync(folder).sort() };
};

await test('pc-appen kender sin videomotor, og webappens hent-link vises ikke', async (page) => {
  assert.equal(await page.evaluate(() => typeof window.klipNative?.exportGroups), 'function');
  assert.equal(await page.getByText('Hent Klipsamler til Windows').count(), 0);
});

await test('hver optagelse gemmes i en mappe; utrimmede dele sættes sammen uden genkodning', async (page, out) => {
  await load(page, [...parts, alone, memory]);
  await exportAll(page);
  const { folder, files } = savedIn(out);
  assert.equal(files.length, 3, files.join(', '));
  assert.ok(await page.getByText(/3 uden genkodning/).isVisible(), 'alle tre uden genkodning');
  const joined = files.map((f) => ({ f, d: durationOf(join(folder, f)) })).sort((a, b) => b.d - a.d);
  // Minde (12 s, kopieret), optagelsen (to dele á 3 s = 6 s) og det enlige klip (3 s).
  assert.ok(Math.abs(joined[0].d - 12) < 0.3, `minde ${joined[0].d}`);
  assert.ok(Math.abs(joined[1].d - 6) < 0.4, `optagelse ${joined[1].d}`);
  assert.ok(Math.abs(joined[2].d - 3) < 0.3, `enligt klip ${joined[2].d}`);
});

await test('med fast opløsning kodes optagelsen om i den valgte størrelse', async (page, out) => {
  await load(page, [...parts]);
  await page.getByRole('button', { name: 'Vælg alle viste' }).click();
  await page.locator('.stepper button', { hasText: 'Eksportér' }).click();
  await page.getByRole('radio', { name: '720p', exact: true }).click();
  assert.ok(await page.getByText(/min at behandle/).isVisible());
  await page.getByRole('button', { name: 'Eksportér', exact: true }).click();
  await page.getByRole('button', { name: 'Åbn mappen' }).waitFor({ timeout: 120000 });
  const { folder, files } = savedIn(out);
  assert.equal(files.length, 1);
  const log = (() => {
    try {
      execFileSync(ffmpeg, ['-hide_banner', '-i', join(folder, files[0])], { stdio: 'pipe' });
    } catch (e) {
      return String(e.stderr);
    }
  })();
  assert.match(log, /, 720x12\d\d/); // kort side 720, klippenes eget format (480x854 → 720x1282)
  assert.ok(Math.abs(durationOf(join(folder, files[0])) - 6) < 0.4);
});

await test('filer uden sti på disken skrives til en midlertidig fil', async (page) => {
  const p = await page.evaluate(async () => {
    const f = new File([new Uint8Array(70 * 1024 * 1024).fill(7)], 'zip-klip.mp4');
    return window.klipNative.materialize(f);
  });
  assert.match(p, /zip-klip\.mp4$/);
  const { statSync } = await import('node:fs');
  assert.equal(statSync(p).size, 70 * 1024 * 1024);
});

await test('en hentet opdatering vises med "Genstart nu", og versionen står i menuen', async (page, out, app) => {
  assert.equal(await page.locator('.update-notice').count(), 0, 'ingen besked uden ny udgave');
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('update-state', { status: 'ready', current: '1.0.5', version: '1.0.6' }),
  );
  await page.locator('.update-notice').waitFor();
  assert.match(await page.locator('.update-notice').innerText(), /Ny udgave 1\.0\.6.*lukker Klipsamler/s);
  assert.ok(await page.getByRole('button', { name: 'Genstart nu' }).isVisible());
  await page.getByRole('button', { name: 'Indstillinger' }).click();
  assert.ok(await page.locator('.menu').getByText('Klipsamler 1.0.5 · 1.0.6 installeres ved lukning').isVisible());
  await page.getByRole('button', { name: 'Indstillinger' }).click();
  await page.getByRole('button', { name: 'Senere' }).click();
  assert.equal(await page.locator('.update-notice').count(), 0);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('update-state', { status: 'available-portable', current: '1.0.5', version: '1.0.7' }),
  );
  assert.equal(await page.locator('.update-notice').count(), 0, '"Senere" gælder resten af sessionen');
});

console.log(failures ? `\n${failures} fejl` : '\nAlle pc-app-tests bestået');
process.exit(failures ? 1 : 0);
