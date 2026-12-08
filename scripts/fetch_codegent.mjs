import fs from 'fs';

async function main() {
  const res = await fetch('https://codegent.webflow.io');
  const html = await res.text();
  fs.writeFileSync('docs/orix-architecture/codegent_source.html', html, 'utf-8');
  console.log('Saved codegent_source.html, length:', html.length);
}

main().catch(console.error);
