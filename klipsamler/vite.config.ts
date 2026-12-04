import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base: './' gør at den byggede app virker fra enhver undermappe,
// fx https://<bruger>.github.io/<repo>/ på GitHub Pages.
export default defineConfig({
  base: './',
  plugins: [react()],
  optimizeDeps: {
    // FFmpeg.wasm starter sin egen Web Worker og må ikke pre-bundles af Vite.
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
  worker: {
    format: 'es',
  },
});
