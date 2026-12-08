import fs from 'fs';

const html = fs.readFileSync('docs/orix-architecture/codegent_source.html', 'utf-8');

// Match sections, headings, badges
console.log('=== TITLES / HEADINGS MATCHED ===');
const headingRegex = /<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi;
let match;
while ((match = headingRegex.exec(html)) !== null) {
  const clean = match[2].replace(/<[^>]+>/g, '').trim();
  if (clean) {
    console.log(`${match[1]}: ${clean}`);
  }
}

console.log('\n=== PILL BADGES ===');
const badgeRegex = /<div[^>]*class="[^"]*badge[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
while ((match = badgeRegex.exec(html)) !== null) {
  const clean = match[1].replace(/<[^>]+>/g, '').trim();
  if (clean) {
    console.log(`Badge: ${clean}`);
  }
}

console.log('\n=== BUTTONS / CTAS ===');
const btnRegex = /<a[^>]*class="[^"]*button[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
while ((match = btnRegex.exec(html)) !== null) {
  const clean = match[1].replace(/<[^>]+>/g, '').trim();
  if (clean) {
    console.log(`Button: ${clean}`);
  }
}
