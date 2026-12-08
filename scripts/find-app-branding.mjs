import fs from 'fs';
import path from 'path';

function walk(dir, fileList = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath, fileList);
    } else if (entry.isFile() && (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts'))) {
      fileList.push(fullPath);
    }
  }
  return fileList;
}

const files = walk('app');
const results = [];

for (const f of files) {
  const rel = f.replace(/\\/g, '/');
  const content = fs.readFileSync(f, 'utf8');
  const lines = content.split('\n');
  lines.forEach((l, idx) => {
    const trimmed = l.trim();
    // Exclude CSS classes like `bg-bolt-elements-`, `text-bolt-elements-`, `--bolt-`
    const isPureCssOrToken = /^(className=|class=|style=|const [a-zA-Z0-9_]+ = ['"]--bolt|--bolt-elements|bg-bolt-|text-bolt-|border-bolt-|from-bolt-|to-bolt-)/.test(trimmed);
    const hasCssTokenOnly = trimmed.includes('bolt-elements-') && !trimmed.includes('Bolt') && !trimmed.includes('bolt.diy') && !trimmed.includes('StackBlitz');

    if (isPureCssOrToken || hasCssTokenOnly) return;

    if (/\b(bolt|stackblitz)\b/i.test(trimmed)) {
      results.push({
        file: rel,
        line: idx + 1,
        code: trimmed.slice(0, 160),
      });
    }
  });
}

console.log(`Found ${results.length} code lines with Bolt/StackBlitz references in app/`);
fs.writeFileSync('scripts/app-branding-occurrences.json', JSON.stringify(results, null, 2));

// Group by file
const byFile = {};
for (const r of results) {
  byFile[r.file] = (byFile[r.file] || 0) + 1;
}
console.log(Object.entries(byFile).sort((a,b)=>b[1]-a[1]));
