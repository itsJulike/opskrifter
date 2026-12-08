// Pc-appens eksport: klip, hvor videoen starter efter lyden (typisk fra telefon/Snapchat), må
// ikke give sort billede i starten. Kun syntetiske testklip.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const engine = require('../electron/engine.cjs');
const ffmpeg = require('ffmpeg-static');
const dir = mkdtempSync(join(tmpdir(), 'klip-align-'));
const ff = (args) => execFileSync(ffmpeg, ['-y', '-loglevel', 'error', ...args]);


try {
  const raw = join(dir, 'raw.mp4');
  const late = join(dir, 'late.mp4');
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=360x640:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3.5', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-bf', '2', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', raw]);
  // Videosporet rykkes et halvt sekund: lyden begynder før det første billede.
  ff(['-itsoffset', '0.5', '-i', raw, '-i', raw, '-map', '0:v', '-map', '1:a', '-c', 'copy', late]);

  assert.ok(Math.abs((await engine.videoLead(late)) - 0.5) < 0.02, 'måler forsinkelsen');
  assert.equal(await engine.videoLead(raw), 0, 'normalt klip har ingen forsinkelse');

  const outDir = join(dir, 'ud');
  const settings = { fit: 'fit', fps: 30, preset: 'ultrafast', crf: 28 };
  const res = await engine.exportGroups(
    {
      outDir, settings, copyAllowed: true, hw: null,
      groups: [
        { name: 'enkelt', w: 360, h: 640, files: [{ path: late, trimStart: 0 }] },
        { name: 'samlet', w: 360, h: 640, files: [{ path: late, trimStart: 0 }, { path: late, trimStart: 0 }] },
        { name: 'kodet', w: 360, h: 640, files: [{ path: late, trimStart: 0, trimEnd: 2.8 }] },
        { name: 'normal', w: 360, h: 640, files: [{ path: raw, trimStart: 0 }] },
      ],
    },
    {},
  );
  assert.deepEqual(res.counts, { copied: 1, joined: 2, encoded: 1 });
  for (const f of res.files) {
    const lead = await engine.videoLead(join(outDir, f.name));
    assert.equal(lead, 0, `${f.name}: videoen starter ${lead} s efter lyden`);
  }
  console.log('align: ok');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
