// Runs before `npm run dev`, `build` and `preview`. If a dependency listed in package.json
// is missing from node_modules (for example after a `git pull` that added one), install it
// automatically so the dev server never fails with "Failed to resolve import".
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
const missing = deps.filter((d) => !existsSync(join(root, 'node_modules', d, 'package.json')));

if (missing.length) {
  console.log(`Installing missing packages: ${missing.join(', ')} ...`);
  execSync('npm install', { cwd: root, stdio: 'inherit' });
}
