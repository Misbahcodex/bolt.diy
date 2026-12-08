import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(path.join(repoRoot, 'package.json'));

function resolveEslintBin() {
  try {
    const pkgPath = require.resolve('eslint/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.eslint;
    if (binRel) {
      return path.resolve(path.dirname(pkgPath), binRel);
    }
  } catch {
    // Fall back to pnpm store copy when node_modules/.bin/eslint is not hoisted yet.
  }

  const pnpmDir = path.join(repoRoot, 'node_modules', '.pnpm');
  if (fs.existsSync(pnpmDir)) {
    const match = fs
      .readdirSync(pnpmDir)
      .filter((entry) => entry.startsWith('eslint@'))
      .sort()
      .pop();

    if (match) {
      const candidate = path.join(pnpmDir, match, 'node_modules', 'eslint', 'bin', 'eslint.js');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  console.error('ESLint binary could not be resolved. Run pnpm install to populate node_modules.');
  process.exit(1);
}

const eslintBin = resolveEslintBin();
const args = process.argv.slice(2);
const result = spawnSync(process.execPath, [eslintBin, ...args], {
  cwd: repoRoot,
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
