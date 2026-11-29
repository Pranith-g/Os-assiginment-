// Builds a single self-contained HTML page (CSS + JS inlined) from dist/index.html.
// Used for the hosted preview. Run after `vite build`:  node scripts/single-file.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
let html = readFileSync(join(dist, 'index.html'), 'utf8');

html = html.replace(/<link rel="stylesheet"[^>]*href="\.?\/?(assets\/[^"]+\.css)"[^>]*>/g, (_, p) =>
  `<style>\n${readFileSync(join(dist, p), 'utf8')}\n</style>`);
html = html.replace(/<script type="module"[^>]*src="\.?\/?(assets\/[^"]+\.js)"[^>]*><\/script>/g, (_, p) =>
  `<script type="module">\n${readFileSync(join(dist, p), 'utf8').replace(/<\/script/gi, '<\\/script')}\n</script>`);

const full = html;
// Hosted artifact pages are wrapped in their own document skeleton: keep only head assets + body.
const head = html.match(/<head>([\s\S]*?)<\/head>/)[1]
  .replace(/<meta charset[^>]*>\s*/, '').replace(/<meta name="viewport"[^>]*>\s*/, '');
const body = html.match(/<body>([\s\S]*?)<\/body>/)[1];
const fragment = `${head.trim()}\n${body.trim()}\n`;

mkdirSync(join(root, 'dist-single'), { recursive: true });
writeFileSync(join(root, 'dist-single', 'semaphore-junction.html'), full);
writeFileSync(join(root, 'dist-single', 'artifact.html'), fragment);
console.log('wrote dist-single/semaphore-junction.html and dist-single/artifact.html',
  (full.length / 1024).toFixed(1) + ' KB');
