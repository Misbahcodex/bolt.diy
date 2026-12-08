import { chromium } from '@playwright/test';
import path from 'path';

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

  // 1. Light Mode Desktop
  {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.addInitScript(() => {
      localStorage.setItem('bolt_theme', 'light');
    });
    const page = await context.newPage();
    console.log('Navigating Light Desktop...');
    await page.goto('http://127.0.0.1:5173/landing', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForSelector('header', { timeout: 15000 });
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.setAttribute('data-color-theme', 'light');
      localStorage.setItem('bolt_theme', 'light');
    });
    await page.waitForTimeout(1500);

    const fullPath = path.resolve('docs/orix-architecture/screenshots/orix-landing-light-desktop-full.png');
    await page.screenshot({ path: fullPath, fullPage: true });
    console.log('Saved Light Desktop Full:', fullPath);

    const heroPath = path.resolve('docs/orix-architecture/screenshots/orix-landing-light-desktop-hero.png');
    await page.screenshot({ path: heroPath });
    console.log('Saved Light Desktop Hero:', heroPath);
    await context.close();
  }

  // 2. Light Mode Mobile
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.addInitScript(() => {
      localStorage.setItem('bolt_theme', 'light');
    });
    const page = await context.newPage();
    console.log('Navigating Light Mobile...');
    await page.goto('http://127.0.0.1:5173/landing', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForSelector('header', { timeout: 15000 });
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.setAttribute('data-color-theme', 'light');
      localStorage.setItem('bolt_theme', 'light');
    });
    await page.waitForTimeout(1500);

    const mobilePath = path.resolve('docs/orix-architecture/screenshots/orix-landing-light-mobile-full.png');
    await page.screenshot({ path: mobilePath, fullPage: true });
    console.log('Saved Light Mobile Full:', mobilePath);
    await context.close();
  }

  // 3. Dark Mode Desktop
  {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.addInitScript(() => {
      localStorage.setItem('bolt_theme', 'dark');
    });
    const page = await context.newPage();
    console.log('Navigating Dark Desktop...');
    await page.goto('http://127.0.0.1:5173/landing', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForSelector('header', { timeout: 15000 });
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.setAttribute('data-color-theme', 'dark');
      localStorage.setItem('bolt_theme', 'dark');
    });
    await page.waitForTimeout(1500);

    const fullPath = path.resolve('docs/orix-architecture/screenshots/orix-landing-dark-desktop-full.png');
    await page.screenshot({ path: fullPath, fullPage: true });
    console.log('Saved Dark Desktop Full:', fullPath);

    const heroPath = path.resolve('docs/orix-architecture/screenshots/orix-landing-dark-desktop-hero.png');
    await page.screenshot({ path: heroPath });
    console.log('Saved Dark Desktop Hero:', heroPath);
    await context.close();
  }

  // 4. Dark Mode Mobile
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.addInitScript(() => {
      localStorage.setItem('bolt_theme', 'dark');
    });
    const page = await context.newPage();
    console.log('Navigating Dark Mobile...');
    await page.goto('http://127.0.0.1:5173/landing', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForSelector('header', { timeout: 15000 });
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.setAttribute('data-color-theme', 'dark');
      localStorage.setItem('bolt_theme', 'dark');
    });
    await page.waitForTimeout(1500);

    const mobilePath = path.resolve('docs/orix-architecture/screenshots/orix-landing-dark-mobile-full.png');
    await page.screenshot({ path: mobilePath, fullPage: true });
    console.log('Saved Dark Mobile Full:', mobilePath);
    await context.close();
  }

  await browser.close();
  console.log('All theme captures completed successfully!');
}

main().catch((err) => {
  console.error('Error in capture-landing-themes:', err);
  process.exit(1);
});
