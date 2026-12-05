// Ende-til-ende røgtest: import → automatisk gruppering → eksport (rigtig ffmpeg.wasm).
// Kør: npm run build && npm run test:e2e   (kræver ffmpeg-CLI til testklippene)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { makeFixtures } from './fixtures.mjs';

const dir = mkdtempSync(join(tmpdir(), 'klip-e2e-'));
const { parts, alone } = makeFixtures(join(dir, 'fx'));
const server = spawn('npx', ['vite', 'preview', '--port', '4174', '--strictPort'], { stdio: 'pipe', detached: true });
await new Promise((r) => server.stdout.on('data', (d) => /4174/.test(d) && r()));
const browser = await chromium.launch();
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:4174/?debug');
  await page.setInputFiles('input[type=file]', [...parts, alone]);
  await page.waitForFunction(() => window.klipsamler?.clips.length === 3 && window.klipsamler.clips.every((c) => c.status !== 'loading'), null, { timeout: 60000 });
  await page.waitForTimeout(500);

  const chips = (await page.locator('.chip').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  console.log('filtre:', chips.join(' | '));
  assert.deepEqual(chips, ['Alle 2', 'Optagelser 1', 'Enkeltklip 1', 'Tjek 0', 'Alle', 'Ikke valgt 2', 'Valgt 0']);
  const order = await page.evaluate(() => window.klipsamler.clips.map((c) => c.name));
  console.log('rækkefølge:', order.join(', '));
  assert.deepEqual(order.slice(0, 2), ['b-del.mp4', 'a-del.mp4'], 'delene skal stå i optageorden, ikke navneorden');

  // Intet er valgt fra start: vælg alt.
  await page.getByRole('button', { name: 'Vælg alle viste' }).click();
  // Standard: hver optagelse for sig, i én ZIP.
  await page.getByRole('button', { name: /Videre til eksport/ }).click();
  await page.getByRole('button', { name: 'Eksportér', exact: true }).click();
  await page.waitForSelector('.file-list', { timeout: 300000 });
  const files = await page.locator('.file-list li').count();
  console.log('hver for sig:', files, 'filer');
  assert.equal(files, 2);

  // Én samlet video.
  await page.getByRole('button', { name: /Eksportér igen/ }).click();
  await page.getByRole('radio', { name: 'Én samlet video' }).click();
  await page.getByRole('button', { name: 'Eksportér', exact: true }).click();
  await page.waitForSelector('.result-card video', { timeout: 300000 });
  const dl = page.waitForEvent('download');
  await page.locator('.result-card').first().getByRole('link', { name: /Download/ }).first().click();
  const file = join(dir, 'out.mp4');
  await (await dl).saveAs(file);
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=width,height,codec_type', '-of', 'json', file]));
  const v = info.streams.find((s) => s.codec_type === 'video');
  const dur = Number(info.format.duration);
  console.log(`samlet video: ${v.width}×${v.height}, ${dur.toFixed(2)} s`);
  assert.ok(Math.abs(dur - 9) < 0.4, 'samlet video skal være ca. 9 sek (tre klip á 3)');
  assert.ok(info.streams.some((s) => s.codec_type === 'audio'), 'lyd skal være med');
  assert.deepEqual(errors, []);
  console.log('OK');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  process.kill(-server.pid);
  process.exit(failed ? 1 : 0);
}
