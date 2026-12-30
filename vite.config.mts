import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const directory = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  root: resolve(directory, 'src/renderer'), base: './',
  build: { outDir: resolve(directory, 'dist/renderer'), emptyOutDir: true },
});
