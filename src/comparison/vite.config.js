import { defineConfig } from 'vite';

// A separate entry and output: the standard game build never ships the experiment.
export default defineConfig({
  publicDir: '../../public',
  build: { target: 'es2022', outDir: '../../test-results/ringside', emptyOutDir: true },
});
