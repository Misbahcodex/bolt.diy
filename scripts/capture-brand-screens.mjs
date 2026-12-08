import { chromium } from '@playwright/test';
import path from 'path';
import fs from 'fs';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/orix-architecture/screenshots');
if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function run() {
  console.log('Launching Chrome browser...');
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
    { name: 'sb-localhost-auth-token', value: encoded, domain: 'localhost', path: '/' },
    { name: 'sb-localhost-auth-token.0', value: encoded, domain: 'localhost', path: '/' },
  ]);

  const page = await context.newPage();

  // 1. Capture Login Page
  console.log('Capturing login page...');
  try {
    const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const loginPage = await loginContext.newPage();
    await loginPage.goto('http://127.0.0.1:5173/auth/login', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await loginPage.waitForTimeout(2000);
    await loginPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'brand-login.png'), fullPage: false });
    console.log('Saved brand-login.png');
    await loginContext.close();
  } catch (err) {
    console.error('Error capturing login page:', err.message);
  }

  // 2. Capture Main Empty State (Light Mode)
  console.log('Capturing main empty state...');
  try {
    await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('textarea', { timeout: 15000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'brand-empty-state.png'), fullPage: false });
    console.log('Saved brand-empty-state.png');
  } catch (err) {
    console.error('Error capturing empty state:', err.message);
  }

  // 3. Capture Dark Mode Workspace
  console.log('Capturing dark mode workspace...');
  try {
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
      localStorage.setItem('bolt_theme', 'dark');
    });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'brand-dark-mode.png'), fullPage: false });
    console.log('Saved brand-dark-mode.png');

    // Restore light theme
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      localStorage.setItem('bolt_theme', 'light');
    });
    await page.waitForTimeout(500);
  } catch (err) {
    console.error('Error capturing dark mode:', err.message);
  }

  // 4. Capture Settings Modal / Panel
  console.log('Capturing settings panel...');
  try {
    const settingsButton = page.locator('button[title="Settings"]').first();
    if (await settingsButton.isVisible()) {
      await settingsButton.click();
      await page.waitForTimeout(3000);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'brand-settings.png'), fullPage: false });
      console.log('Saved brand-settings.png with settings modal open');

      // Close settings dialog
      await page.keyboard.press('Escape');
      await page.waitForTimeout(1000);
    } else {
      console.log('Settings button not visible');
    }
  } catch (err) {
    console.error('Error capturing settings:', err.message);
  }

  // 5. Active Workspace & Terminal
  console.log('Capturing active workspace and terminal...');
  try {
    const textarea = page.locator('textarea').first();
    if (await textarea.isVisible()) {
      await textarea.fill('Build a modern customer relationship dashboard with responsive charts');
      await page.waitForTimeout(400);

      const sendBtn = page.locator('button[aria-label="Send message"], button:has-text("Run"), button:has-text("Send")').first();
      if (await sendBtn.isVisible()) {
        await sendBtn.click();
        await page.waitForTimeout(3000);
      }
    }

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'brand-active-workspace.png'), fullPage: false });
    console.log('Saved brand-active-workspace.png');

    // Open terminal tab
    const terminalTab = page.locator('button:has-text("ORIX Terminal"), [data-tab="terminal"]').first();
    if (await terminalTab.isVisible()) {
      await terminalTab.click();
      await page.waitForTimeout(1000);
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'brand-terminal.png'), fullPage: false });
    console.log('Saved brand-terminal.png');
  } catch (err) {
    console.error('Error capturing active workspace / terminal:', err.message);
  }

  await browser.close();
  console.log('Successfully completed all brand captures!');
}

run().catch(console.error);
