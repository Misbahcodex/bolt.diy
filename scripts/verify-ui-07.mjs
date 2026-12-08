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
    interactions: {},
  };

  // 1. Responsive & Theme Screenshots + Geometry Checks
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
        const buttons = Array.from(document.querySelectorAll('#examples button'));
        const composerBox = textarea?.parentElement;

        const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
        const h1Rect = h1?.getBoundingClientRect();
        const boxRect = composerBox?.getBoundingClientRect();
        const btnRects = buttons.map((b) => {
          const r = b.getBoundingClientRect();
          return {
            text: b.textContent?.trim(),
            left: Math.round(r.left),
            right: Math.round(r.right),
            top: Math.round(r.top),
            bottom: Math.round(r.bottom),
            width: Math.round(r.width),
            height: Math.round(r.height),
          };
        });

        // Check overlap among quick-action buttons
        let overlap = false;
        for (let i = 0; i < btnRects.length; i++) {
          for (let j = i + 1; j < btnRects.length; j++) {
            const a = btnRects[i];
            const b = btnRects[j];
            const horizOverlap = a.left < b.right && a.right > b.left;
            const vertOverlap = a.top < b.bottom && a.bottom > b.top;
            if (horizOverlap && vertOverlap) {
              overlap = true;
            }
          }
        }

        return {
          headingText: h1?.textContent?.trim(),
          placeholderText: textarea?.getAttribute('placeholder'),
          docOverflow,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          composerFitsViewport: boxRect ? boxRect.left >= 0 && boxRect.right <= window.innerWidth : false,
          composerWidth: boxRect ? Math.round(boxRect.width) : 0,
          headingLinesOk: h1Rect ? h1Rect.height < 120 : false,
          buttonCount: buttons.length,
          buttonOverlap: overlap,
          buttonsFitViewport: btnRects.every((r) => r.left >= 0 && r.right <= window.innerWidth),
          buttonRects: btnRects,
        };
      });

      const outPath = path.resolve(`docs/orix-architecture/screenshots/ui-07-after-${theme}-${vp.name}.png`);
      await page.screenshot({ path: outPath });
      console.log(`Captured ${theme} ${vp.name}:`, JSON.stringify({ ...geometry, buttonRects: undefined }));

      if (geometry.docOverflow) {
        throw new Error(`Horizontal overflow detected on ${theme} ${vp.name}: ${geometry.scrollWidth} > ${geometry.innerWidth}`);
      }
      if (geometry.buttonOverlap) {
        throw new Error(`Quick-action button overlap detected on ${theme} ${vp.name}`);
      }
      if (!geometry.buttonsFitViewport || !geometry.composerFitsViewport) {
        throw new Error(`Element clipped outside viewport on ${theme} ${vp.name}`);
      }

      results.viewports.push({ viewport: vp.name, theme, ...geometry });
      await context.close();
    }
  }

  // 2. Interactive Functional Verification (Desktop)
  {
    const context = await createAuthedContext(browser, { width: 1440, height: 900 }, 'dark');
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('textarea', { timeout: 20000 });
    await page.waitForTimeout(600);

    // 2a. Verify Heading & Placeholder
    const heading = await page.locator('#intro h1').textContent();
    const placeholder = await page.locator('#intro textarea').getAttribute('placeholder');
    results.interactions.headingMatch = heading?.trim() === "Let's build and prototype.";
    results.interactions.placeholderMatch = placeholder === 'Build a web app that...';

    // 2b. Test all 4 quick-action buttons
    const optionButtons = page.locator('#examples button');
    const optionCount = await optionButtons.count();
    const optionResults = [];

    for (let i = 0; i < optionCount; i++) {
      const btn = optionButtons.nth(i);
      const label = (await btn.textContent())?.trim();
      await btn.click();
      const val = await page.locator('#intro textarea').inputValue();
      const pressed = await btn.getAttribute('aria-pressed');
      const isFocused = await page.locator('#intro textarea').evaluate((el) => document.activeElement === el);
      optionResults.push({
        label,
        populatedLength: val.length,
        ariaPressed: pressed,
        textareaFocused: isFocused,
      });
    }
    results.interactions.quickActions = optionResults;

    // 2c. Test typing clears placeholder behavior & enables Run + Enhance
    await page.locator('#intro textarea').fill('');
    const runDisabledWhenEmpty = await page.locator('button[title="Run prompt"]').isDisabled();
    await page.locator('#intro textarea').fill('Create a clean task manager app');
    const typedValue = await page.locator('#intro textarea').inputValue();
    const runEnabledWhenTyped = !(await page.locator('button[title="Run prompt"]').isDisabled());
    const enhanceEnabledWhenTyped = !(await page.locator('button[title="Enhance prompt with AI"]').isDisabled());
    results.interactions.typingAndControls = {
      runDisabledWhenEmpty,
      typedValue,
      runEnabledWhenTyped,
      enhanceEnabledWhenTyped,
    };

    // 2d. Test file attachment control (mock image upload)
    // Intercept dynamic file input creation to verify handleFileUpload fires and renders preview
    await page.evaluate(() => {
      const origCreate = document.createElement.bind(document);
      window.__fileInputTriggered = false;
      document.createElement = (tag, ...args) => {
        const el = origCreate(tag, ...args);
        if (String(tag).toLowerCase() === 'input') {
          const origClick = el.click.bind(el);
          el.click = () => {
            window.__fileInputTriggered = true;
            // Create synthetic 1x1 PNG file and dispatch change
            const bytes = new Uint8Array([
              137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31,
              21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0,
              73, 69, 78, 68, 174, 66, 96, 130,
            ]);
            const file = new File([bytes], 'mockup.png', { type: 'image/png' });
            const dt = new DataTransfer();
            dt.items.add(file);
            Object.defineProperty(el, 'files', { value: dt.files });
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          return el;
        }
        return el;
      };
    });

    await page.locator('button[title="Attach image or file"]').click();
    await page.waitForSelector('img[alt="attachment"]', { timeout: 5000 });
    const attachmentRendered = await page.locator('img[alt="attachment"]').isVisible();
    await page.locator('button[aria-label="Remove attachment"]').click();
    const attachmentRemoved = (await page.locator('img[alt="attachment"]').count()) === 0;
    results.interactions.fileAttachment = {
      fileInputTriggered: await page.evaluate(() => Boolean(window.__fileInputTriggered)),
      attachmentRendered,
      attachmentRemoved,
    };

    // 2e. Test prompt submission transitions out of empty state (mock /api/chat stream)
    await page.route('**/api/chat', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: '0:"Hello from ORIX AI!"\n',
      });
    });

    await page.locator('#intro textarea').fill('Build a simple counter widget');
    await page.locator('button[title="Run prompt"]').click();
    await page.waitForTimeout(1200);
    const introGoneAfterSubmit = (await page.locator('#intro').count()) === 0;
    const messageVisible = await page.getByText('Build a simple counter widget').isVisible().catch(() => false);
    results.interactions.promptSubmission = {
      introGoneAfterSubmit,
      messageVisible,
    };

    await context.close();
  }

  await browser.close();
  console.log('VERIFICATION_SUMMARY:', JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
