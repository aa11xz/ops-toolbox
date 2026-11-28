import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command, isPreview }) => ({
  base:
    command === 'serve' && !isPreview
      ? '/'
      : (process.env.VITE_BASE_PATH ?? '/ops-toolbox/'),
  plugins: [react()],
  worker: {
    format: 'es',
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
}));
