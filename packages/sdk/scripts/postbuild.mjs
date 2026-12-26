import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(__dirname, '..');
const distDir = join(pkgDir, 'dist');
const cliPath = join(distDir, 'packages', 'sdk', 'src', 'cli.js');
const sharedDistDir = join(distDir, 'shared');

chmodSync(cliPath, 0o755);

// Replace emitted schema.d.ts (which references zod) with a zero-dependency re-export
// of pure TypeScript types, and strip unused runtime schema/providers artifacts.
for (const unused of [
  'schema.js',
  'schema.js.map',
  'schema.d.ts.map',
  'providers.js',
  'providers.js.map',
  'providers.d.ts',
  'providers.d.ts.map',
]) {
  const target = join(sharedDistDir, unused);
  if (existsSync(target)) {
    rmSync(target, { force: true });
  }
}

const schemaDts = join(sharedDistDir, 'schema.d.ts');
if (existsSync(schemaDts)) {
  writeFileSync(schemaDts, "export * from './types.js';\n", 'utf-8');
}

// Ensure type-only imports from './schema' in .d.ts use explicit ESM './schema.js'
const optimizerDts = join(sharedDistDir, 'optimizer.d.ts');
if (existsSync(optimizerDts)) {
  const raw = readFileSync(optimizerDts, 'utf-8');
  writeFileSync(optimizerDts, raw.replace(/from '\.\/schema';/g, "from './schema.js';"), 'utf-8');
}

// Verify zero external runtime dependencies in emitted .js and .d.ts files
function walk(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...walk(full));
    } else if (full.endsWith('.js') || full.endsWith('.d.ts')) {
      results.push(full);
    }
  }
  return results;
}

const IMPORT_RE = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const violations = [];

for (const file of walk(distDir)) {
  const content = readFileSync(file, 'utf-8');
  for (const match of content.matchAll(IMPORT_RE)) {
    const specifier = match[1] ?? match[2];
    if (!specifier) continue;
    if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('node:')) {
      continue;
    }
    violations.push(`${file}: unexpected external import "${specifier}"`);
  }
}

if (violations.length > 0) {
  console.error('SDK postbuild check failed — external imports detected:\n' + violations.join('\n'));
  process.exit(1);
}

console.log(`[OK] @value-rate/sdk built cleanly with zero external dependencies (${cliPath})`);
