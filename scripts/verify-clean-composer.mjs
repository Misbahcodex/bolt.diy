import { chromium } from '@playwright/test';
import path from 'path';

const viewports = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'laptop-1366x768', width: 1366, height: 768 },
  { name: 'tablet-768x1024', width: 768, height: 1024 },
  { name: 'mobile-390x844', width: 390, height: 844 },
];

async function createAuthedContext(browser, viewport, theme) {
  const context = await browser.newContext({
    viewport,
    extraHTTPHeaders: { Authorization: 'Bearer mock_jwt_session_token' },
  });

  await context.addInitScript((targetTheme) => {
    localStorage.setItem('bolt_onboarding_completed', 'true');
    localStorage.setItem('bolt_theme', targetTheme);
  }, theme);

  const cookieData = JSON.stringify(['mock_jwt_session_token', 'mock_refresh_token']);
  const encoded = Buffer.from(cookieData).toString('base64');
  await context.addCookies([
    { name: 'sb-127-auth-token', value: encoded, domain: '127.0.0.1', path: '/' },
    { name: 'sb-127-auth-token.0', value: encoded, domain: '127.0.0.1', path: '/' },
  ]);

  return context;
}

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

  const results = {
    viewports: [],
    menuChecks: {},
  };

  for (const vp of viewports) {
    for (const theme of ['light', 'dark']) {
      const context = await createAuthedContext(browser, { width: vp.width, height: vp.height }, theme);
      const page = await context.newPage();

      await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForSelector('textarea', { timeout: 20000 });

      await page.evaluate((targetTheme) => {
        document.documentElement.setAttribute('data-theme', targetTheme);
        document.documentElement.setAttribute('data-color-theme', targetTheme);
        localStorage.setItem('bolt_theme', targetTheme);
      }, theme);
      await page.waitForTimeout(800);

      const geometry = await page.evaluate(() => {
        const h1 = document.querySelector('#intro h1');
        const textarea = document.querySelector('#intro textarea');
        const examples = document.querySelector('#examples');
        const visibleImportBtns = Array.from(document.querySelectorAll('#intro button')).filter((b) => {
          const txt = b.textContent?.trim() || '';
          return (txt.includes('Import') || txt.includes('Clone')) && b.offsetParent !== null;
        });

        const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
        const boxRect = textarea?.parentElement?.getBoundingClientRect();

        return {
          headingText: h1?.textContent?.trim(),
          placeholderText: textarea?.getAttribute('placeholder'),
          examplesRemoved: examples === null,
          visibleImportBtnsCount: visibleImportBtns.length,
          docOverflow,
          composerFitsViewport: boxRect ? boxRect.left >= 0 && boxRect.right <= window.innerWidth : false,
        };
      });

      if (geometry.docOverflow) {
        throw new Error(`Horizontal overflow on ${theme} ${vp.name}`);
      }
      if (!geometry.examplesRemoved || geometry.visibleImportBtnsCount !== 0) {
        throw new Error(`Surface beneath prompt is not clean on ${theme} ${vp.name}: ${JSON.stringify(geometry)}`);
      }

      const outPath = path.resolve(`docs/orix-architecture/screenshots/ui-07-clean-${theme}-${vp.name}.png`);
      await page.screenshot({ path: outPath });
      console.log(`Captured ${theme} ${vp.name}:`, JSON.stringify(geometry));

      results.viewports.push({ viewport: vp.name, theme, ...geometry });
      await context.close();
    }
  }

  // Test + Dropdown Menu in Light and Dark mode + Interactions
  for (const theme of ['dark', 'light']) {
    const context = await createAuthedContext(browser, { width: 1440, height: 900 }, theme);
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('textarea', { timeout: 20000 });
    await page.evaluate((targetTheme) => {
      document.documentElement.setAttribute('data-theme', targetTheme);
      document.documentElement.setAttribute('data-color-theme', targetTheme);
      localStorage.setItem('bolt_theme', targetTheme);
    }, theme);
    await page.waitForTimeout(600);

    // Click + button
    const plusBtn = page.locator('button[aria-label="Attach file or import project"]');
    await plusBtn.click();
    await page.waitForSelector('[role="menuitem"]', { timeout: 5000 });
    await page.waitForTimeout(200);

    const items = await page.locator('[role="menuitem"]').allTextContents();
    const menuPath = path.resolve(`docs/orix-architecture/screenshots/ui-07-plus-menu-${theme}.png`);
    await page.screenshot({ path: menuPath });

    // Verify all 4 items exist
    const hasAll4 =
      items.some((t) => t.includes('Upload image or file')) &&
      items.some((t) => t.includes('Import folder')) &&
      items.some((t) => t.includes('Import ZIP')) &&
      items.some((t) => t.includes('Clone a repo'));

    if (!hasAll4) {
      throw new Error(`Missing expected menu items in ${theme}: ${JSON.stringify(items)}`);
    }

    // Click "Upload image or file" and verify synthetic file upload
    if (theme === 'dark') {
      await page.evaluate(() => {
        const origCreate = document.createElement.bind(document);
        window.__uploadTriggered = false;
        document.createElement = (tag, ...args) => {
          const el = origCreate(tag, ...args);
          if (String(tag).toLowerCase() === 'input') {
            el.click = () => {
              window.__uploadTriggered = true;
              const bytes = new Uint8Array([
                137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31,
                21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45, 180, 0, 0, 0,
                0, 73, 69, 78, 68, 174, 66, 96, 130,
              ]);
              const file = new File([bytes], 'test.png', { type: 'image/png' });
              const dt = new DataTransfer();
              dt.items.add(file);
              Object.defineProperty(el, 'files', { value: dt.files });
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
          }
          return el;
        };
      });

      await page.getByRole('menuitem', { name: 'Upload image or file' }).click();
      await page.waitForSelector('img[alt="attachment"]', { timeout: 5000 });
      const uploadOk = await page.evaluate(() => Boolean(window.__uploadTriggered));

      // Verify Import folder and Import ZIP hidden inputs can be triggered from menu
      await plusBtn.click();
      await page.waitForSelector('[role="menuitem"]', { timeout: 5000 });
      await page.evaluate(() => {
        window.__folderClickCount = 0;
        window.__zipClickCount = 0;
        const folderInput = document.getElementById('folder-import');
        const zipInput = document.querySelector('input[accept=".zip"]');
        if (folderInput) folderInput.click = () => { window.__folderClickCount++; };
        if (zipInput) zipInput.click = () => { window.__zipClickCount++; };
      });
      await page.getByRole('menuitem', { name: 'Import folder' }).click();
      await page.waitForTimeout(150);

      await plusBtn.click();
      await page.waitForSelector('[role="menuitem"]', { timeout: 5000 });
      await page.getByRole('menuitem', { name: 'Import ZIP' }).click();
      await page.waitForTimeout(150);

      const importTriggersOk = await page.evaluate(() => ({
        folderTriggered: window.__folderClickCount === 1,
        zipTriggered: window.__zipClickCount === 1,
      }));

      results.menuChecks[theme] = { items, uploadOk, ...importTriggersOk };
    } else {
      results.menuChecks[theme] = { items };
    }

    await context.close();
  }

  await browser.close();
  console.log('CLEAN_COMPOSER_VERIFICATION:', JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
