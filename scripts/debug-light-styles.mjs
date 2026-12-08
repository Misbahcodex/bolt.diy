import { chromium } from '@playwright/test';

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:5173/landing', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    document.documentElement.setAttribute('data-color-theme', 'light');
  });
  await page.waitForTimeout(1000);

  const buttonInfo = await page.evaluate(() => {
    const btn = document.querySelector('.orix-landing-btn-primary');
    const badge = document.querySelector('.orix-landing-badge');
    const getStyles = (el) => {
      if (!el) return null;
      const s = window.getComputedStyle(el);
      return {
        background: s.background,
        backgroundColor: s.backgroundColor,
        backgroundImage: s.backgroundImage,
        color: s.color,
        border: s.border,
        display: s.display,
        borderRadius: s.borderRadius,
      };
    };
    return {
      btn: getStyles(btn),
      badge: getStyles(badge),
      htmlTheme: document.documentElement.getAttribute('data-theme'),
      varBtnBg: window.getComputedStyle(document.documentElement).getPropertyValue('--orix-landing-btn-primary-bg'),
    };
  });

  console.log('Styles debug:', JSON.stringify(buttonInfo, null, 2));
  await browser.close();
}

main().catch(console.error);
