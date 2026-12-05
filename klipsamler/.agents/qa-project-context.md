# QA-kontekst: Klipsamler

- **Hvad:** 100 % klientside React 19 + Vite 8 + TypeScript-app, der samler Snapchat-klip med ffmpeg.wasm (single-thread). Ingen backend, ingen login, intet netværk efter indlæsning.
- **Live:** https://itsjulike.github.io/opskrifter/klip/ (bygget `dist/` kopieres til `klip/` på `main`).
- **Kør:** `npm ci`, `npm run dev` eller `npm run build && npx vite preview`.
- **Tests:**
  - `npm test` (vitest, Node): ren logik i `src/lib/__tests__/` (kontinuitet, ZIP, formattering, filnavne, målstørrelse).
  - `npm run build && npm run test:e2e`: Playwright-røgtest og regressionstests (`e2e/regressions.mjs`) med rigtig ffmpeg.wasm. Kræver `ffmpeg`-CLI (laver syntetiske testklip i `e2e/fixtures.mjs`) og en Playwright med Chromium (ikke en devDependency endnu).
- **Testdata:** kun syntetiske klip fra `e2e/fixtures.mjs`. Julies egne klip ligger ikke i repoet og må ikke committes.
- **Fejlsøgning:** `?debug` i adressen giver `window.klipsamler` (clips, continuityScore, findLinks).
- **Kendte fejl:** markeres med `it.fails`, til de er rettet. Regressionstests for rettede fejl ligger i `e2e/regressions.mjs`.
- **Ikke dækket automatisk:** React-komponenter (ingen komponenttests), iOS Safari og deling til Fotos, store udtræk (hukommelse), ZIP64-læsning.
