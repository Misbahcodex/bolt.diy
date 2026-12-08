import fs from 'fs';

const html = fs.readFileSync('docs/orix-architecture/codegent_source.html', 'utf-8');

// Let's dump all text blocks under sections
const pRegex = /<p[^>]*>([\s\S]*?)<\/p>/gi;
let pMatch;
console.log('=== PARAGRAPHS ===');
while ((pMatch = pRegex.exec(html)) !== null) {
  const clean = pMatch[1].replace(/<[^>]+>/g, '').trim();
  if (clean && clean.length > 15) {
    console.log(`P: ${clean}\n`);
  }
}

// Pricing details
const priceMatches = html.match(/\$\d+/g);
console.log('=== PRICES ===', priceMatches);

// Testimonials / Author names
const authorRegex = /<div[^>]*class="[^"]*(author|testimonial|reviewer|name)[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
let aMatch;
console.log('=== AUTHORS/TESTIMONIALS ===');
while ((aMatch = authorRegex.exec(html)) !== null) {
  const clean = aMatch[2].replace(/<[^>]+>/g, '').trim();
  if (clean) console.log(`Author: ${clean}`);
}
