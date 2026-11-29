import { defineConfig } from 'vite';
// `vite build --mode single` (npm run build:single) inlines the lazily loaded 3D chunk so the
// page can be packed into one HTML file. The normal build keeps Three.js in its own chunk,
// fetched only when the 3D view is opened.
export default defineConfig(({ mode }) => ({
  base: './',
  server: { host: true, port: 5173 },
  build: {
    outDir: 'dist',
    target: 'es2022',
    chunkSizeWarningLimit: 800,
    rollupOptions: mode === 'single' ? { output: { inlineDynamicImports: true } } : {},
  },
}));
