import fs from 'fs';

const html = fs.readFileSync('docs/orix-architecture/codegent_source.html', 'utf-8');

// Match pricing card features
const pricingSection = html.slice(html.indexOf('Simple, Transparent Pricing'), html.indexOf('Loved by 10,000+ Developers'));
console.log('=== PRICING SECTION HTML SNIPPET ===');
console.log(pricingSection.replace(/<[^>]+>/g, '\n').replace(/\n\s*\n/g, '\n'));

// Match badge elements
const badgeRegex = /<div[^>]*class="[^"]*badge[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
let m;
console.log('=== BADGES ===');
const badges = html.match(/class="[^"]*badge[^"]*"[^>]*>([^<]+)/gi);
console.log(badges);
