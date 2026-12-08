import { chromium } from '@playwright/test';
import path from 'path';

const viewports = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'laptop-1366x768', width: 1366, height: 768 },
  { name: 'tablet-768x1024', width: 768, height: 1024 },
  { name: 'mobile-390x844', width: 390, height: 844 },
];

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

  for (const vp of viewports) {
    console.log(`Starting captures for viewport: ${vp.name} (${vp.width}x${vp.height})...`);

    // Capture Light Mode
    {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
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
      await page.waitForTimeout(1000);

      const filePath = path.resolve(`docs/orix-architecture/screenshots/s1-ui-06-light-${vp.name}.png`);
      await page.screenshot({ path: filePath });
      console.log(`Saved ${filePath}`);
      await context.close();
    }

    // Capture Dark Mode
    {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        extraHTTPHeaders: { Authorization: 'Bearer mock_jwt_session_token' },
      });

      await context.addInitScript(() => {
        localStorage.setItem('bolt_onboarding_completed', 'true');
        localStorage.setItem('bolt_theme', 'dark');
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

      await page.evaluate(() => {
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.setAttribute('data-color-theme', 'dark');
        localStorage.setItem('bolt_theme', 'dark');
      });
      await page.waitForTimeout(1000);

      const filePath = path.resolve(`docs/orix-architecture/screenshots/s1-ui-06-dark-${vp.name}.png`);
      await page.screenshot({ path: filePath });
      console.log(`Saved ${filePath}`);
      await context.close();
    }
  }

  await browser.close();
  console.log('All responsive screenshots captured successfully!');
}

main().catch((err) => {
  console.error('Capture error:', err);
  process.exit(1);
});
