import { chromium } from '@playwright/test';

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:5173/landing', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);

  const stylesheets = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('link[rel="stylesheet"], style')).map((el) => {
      return {
        tag: el.tagName,
        href: el.href,
        textContent: el.textContent?.slice(0, 100),
      };
    });
  });

  console.log('Stylesheets loaded in DOM:', stylesheets);
  await browser.close();
}

main().catch(console.error);
