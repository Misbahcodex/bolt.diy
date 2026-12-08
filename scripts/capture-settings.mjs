import { chromium } from '@playwright/test';
import path from 'path';

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders: { Authorization: 'Bearer mock_jwt_session_token' },
  });

  await context.addInitScript(() => {
    localStorage.setItem('bolt_onboarding_completed', 'true');
    localStorage.setItem('bolt_theme', 'light');
  });

  const cookieData = JSON.stringify(['mock_jwt_session_token', 'mock_refresh_token']);
  const encoded = Buffer.from(cookieData).toString('base64');
  await context.addCookies([
    { name: 'sb-127-auth-token', value: encoded, domain: '127.0.0.1', path: '/' },
    { name: 'sb-127-auth-token.0', value: encoded, domain: '127.0.0.1', path: '/' },
  ]);

  const page = await context.newPage();
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('textarea', { timeout: 15000 });
  console.log('Main page loaded');

  const btn = page.locator('button[title="Settings"]').first();
  console.log('Settings button visible:', await btn.isVisible());

  if (await btn.isVisible()) {
    await btn.click();
    console.log('Clicked settings button');
    await page.waitForSelector('text=Back to project', { timeout: 15000 });
    console.log('ControlPanel open!');
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/brand-settings.png') });
    console.log('Saved brand-settings.png successfully!');
  }

  await browser.close();
}

main().catch(console.error);
