import fs from 'fs';
import path from 'path';

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'build',
  'dist',
  '.cache',
  'coverage',
  '.react-router',
]);

const TERMS = ['bolt', 'stackblitz'];

function walk(dir, fileList = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath, fileList);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      // only inspect code / text files
      if (['.ts', '.tsx', '.js', '.jsx', '.cjs', '.mjs', '.json', '.html', '.md', '.css', '.scss', '.svg'].includes(ext)) {
        fileList.push(fullPath);
      }
    }
  }
  return fileList;
}

const allFiles = walk(process.cwd());
const occurrences = [];

for (const filePath of allFiles) {
  const relPath = path.relative(process.cwd(), filePath).replace(/\\/g, '/');
  // Skip report files themselves to avoid self-matches
  if (relPath.includes('S1-BRAND-01') || relPath.includes('branding-audit.mjs')) continue;

  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    lines.forEach((line, index) => {
      const lower = line.toLowerCase();
      for (const term of TERMS) {
        if (lower.includes(term)) {
          occurrences.push({
            file: relPath,
            line: index + 1,
            term,
            snippet: line.trim().slice(0, 160),
          });
          break;
        }
      }
    });
  } catch {}
}

console.log(`Found ${occurrences.length} occurrences across ${new Set(occurrences.map(o => o.file)).size} files.`);

// Categorize occurrences
const categories = {
  customerFacing: [],
  internalTechnical: [],
  legalAttribution: [],
  thirdPartyDependency: [],
  documentationHistorical: [],
};

for (const occ of occurrences) {
  const { file, snippet } = occ;

  // 3. Legal attribution
  if (file === 'LICENSE' || file === 'LICENSE.md' || snippet.includes('MIT License') || snippet.includes('Copyright (c)') || snippet.includes('Copyright 2024') || snippet.includes('StackBlitz, Inc.')) {
    categories.legalAttribution.push(occ);
    continue;
  }

  // 5. Documentation or historical references
  if (file.endsWith('.md')) {
    categories.documentationHistorical.push(occ);
    continue;
  }

  // 4. Third-party dependencies
  if (file === 'package.json' && (snippet.includes('"name":') || snippet.includes('"author":') || snippet.includes('"maintainers@') || snippet.includes('bolt.diy team') || snippet.includes('dependencies') || snippet.includes('devDependencies'))) {
    categories.thirdPartyDependency.push(occ);
    continue;
  }

  // 2. Internal technical references (CSS tokens, nanostore keys, internal filenames/variables)
  if (
    snippet.includes('--bolt-') ||
    snippet.includes('bolt_theme') ||
    snippet.includes('bolt_user_profile') ||
    snippet.includes('bolt_profile') ||
    snippet.includes('bolt_onboarding_completed') ||
    snippet.includes('bolt_interface_options') ||
    snippet.includes('bolt_chat_history') ||
    snippet.includes('bolt_zip_autorun') ||
    snippet.includes('kTheme =') ||
    snippet.includes('bg-bolt-') ||
    snippet.includes('text-bolt-') ||
    snippet.includes('border-bolt-') ||
    snippet.includes('bolt-elements-') ||
    snippet.includes('import {') ||
    snippet.includes('from \'') ||
    snippet.includes('from \"')
  ) {
    categories.internalTechnical.push(occ);
    continue;
  }

  // 1. Customer-facing branding
  categories.customerFacing.push(occ);
}

console.log(`Summary:`);
console.log(`- Customer-facing branding: ${categories.customerFacing.length}`);
console.log(`- Internal technical references: ${categories.internalTechnical.length}`);
console.log(`- Legal copyright/license attribution: ${categories.legalAttribution.length}`);
console.log(`- Third-party package/dependency: ${categories.thirdPartyDependency.length}`);
console.log(`- Documentation / historical: ${categories.documentationHistorical.length}`);

fs.writeFileSync('scripts/audit-results.json', JSON.stringify({
  summary: {
    total: occurrences.length,
    customerFacing: categories.customerFacing.length,
    internalTechnical: categories.internalTechnical.length,
    legalAttribution: categories.legalAttribution.length,
    thirdPartyDependency: categories.thirdPartyDependency.length,
    documentationHistorical: categories.documentationHistorical.length,
  },
  customerFacing: categories.customerFacing,
  legalAttribution: categories.legalAttribution,
  thirdPartyDependency: categories.thirdPartyDependency,
  documentationHistorical: categories.documentationHistorical,
  sampleInternalTechnical: categories.internalTechnical.slice(0, 30),
}, null, 2));

console.log('Saved audit results to scripts/audit-results.json');
