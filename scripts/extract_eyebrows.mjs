import fs from 'fs';

const html = fs.readFileSync('docs/orix-architecture/codegent_source.html', 'utf-8');

// Find small text / eyebrow / tag elements right before h1 and h2
const hRegex = /<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi;
let m;
while ((m = hRegex.exec(html)) !== null) {
  const hPos = m.index;
  const before = html.slice(Math.max(0, hPos - 300), hPos);
  const tagMatches = before.match(/>([^<]{3,30})<\//g);
  console.log(`Heading: ${m[1].replace(/<[^>]+>/g, '').trim()}`);
  console.log(`Tags before:`, tagMatches ? tagMatches.map(t => t.slice(1, -2).trim()).filter(Boolean) : []);
  console.log('---');
}
