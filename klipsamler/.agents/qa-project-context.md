# QA-kontekst: Klipsamler

- **Hvad:** 100 % klientside React 19 + Vite 8 + TypeScript-app, der samler Snapchat-klip med ffmpeg.wasm (single-thread). Ingen backend, ingen login, intet netværk efter indlæsning.
- **Live:** https://itsjulike.github.io/opskrifter/klip/ (bygget `dist/` kopieres til `klip/` på `main`).
- **Kør:** `npm ci`, `npm run dev` eller `npm run build && npx vite preview`.
- **Tests:**
  - `npm test` (vitest, Node): ren logik i `src/lib/__tests__/` (kontinuitet, ZIP, formattering, filnavne, målstørrelse).
  - `npm run build && npm run test:e2e`: Playwright-røgtest og regressionstests (`e2e/regressions.mjs`) med rigtig ffmpeg.wasm. Kræver `ffmpeg`-CLI (laver syntetiske testklip i `e2e/fixtures.mjs`) og en Playwright med Chromium (ikke en devDependency endnu).
- **Testdata:** kun syntetiske klip fra `e2e/fixtures.mjs`. Julies egne klip ligger ikke i repoet og må ikke committes.
- **Fejlsøgning:** `?debug` i adressen giver `window.klipsamler` (clips, continuityScore, findLinks).
  - `npm run build && xvfb-run -a npm run test:desktop`: pc-appen (Electron) med `e2e/desktop.mjs`: eksport til mappe, sammensætning uden genkodning, genkodning ved fast opløsning, filer uden sti. `KLIPSAMLER_APP=<sti>` tester en færdigpakket app (fx `release/linux-unpacked/klipsamler` efter `npx electron-builder --linux dir`). Testene sætter `KLIPSAMLER_TEST` (ingen lukkedialog) og `KLIPSAMLER_OUTDIR` (ingen mappedialog).
- **Pas på:** `npx tsc -b` skriver .js-filer ved siden af kildefilerne, og Vite foretrækker dem. Brug `npx tsc --noEmit` (som `npm run build` gør).
- **Kendte fejl:** markeres med `it.fails`, til de er rettet. Regressionstests for rettede fejl ligger i `e2e/regressions.mjs`.
- **Ikke dækket automatisk:** React-komponenter (ingen komponenttests), iOS Safari og deling til Fotos, selve Windows-installationen (bygges i CI, ikke testet på en rigtig Windows-pc) og grafikkort-kodning, store udtræk (hukommelse), ZIP64-læsning.
