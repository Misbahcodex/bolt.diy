import { chromium } from '@playwright/test';
import path from 'path';

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

  // 1. Desktop full page capture
  {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    console.log('Navigating desktop to http://127.0.0.1:5173/landing ...');
    await page.goto('http://127.0.0.1:5173/landing', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForSelector('header', { timeout: 15000 });
    await page.waitForTimeout(1500);

    const fullPath = path.resolve('docs/orix-architecture/screenshots/orix-landing-desktop-full.png');
    await page.screenshot({ path: fullPath, fullPage: true });
    console.log('Saved full page desktop screenshot:', fullPath);

    const heroPath = path.resolve('docs/orix-architecture/screenshots/orix-landing-desktop-hero.png');
    await page.screenshot({ path: heroPath });
    console.log('Saved hero viewport screenshot:', heroPath);

    await context.close();
  }

  // 2. Mobile full page capture
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    console.log('Navigating mobile to http://127.0.0.1:5173/landing ...');
    await page.goto('http://127.0.0.1:5173/landing', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForSelector('header', { timeout: 15000 });
    await page.waitForTimeout(1500);

    const mobilePath = path.resolve('docs/orix-architecture/screenshots/orix-landing-mobile-full.png');
    await page.screenshot({ path: mobilePath, fullPage: true });
    console.log('Saved mobile screenshot:', mobilePath);

    await context.close();
  }

  await browser.close();
  console.log('Landing page captures completed successfully!');
}

main().catch((err) => {
  console.error('Error in capture-landing:', err);
  process.exit(1);
});
