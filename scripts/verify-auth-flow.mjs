import { chromium } from '@playwright/test';
import path from 'path';

const BASE_URL = 'http://127.0.0.1:5173';

async function runDesktopScenarios(browser) {
  const results = {};
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem('bolt_onboarding_completed', 'true');
  });
  const page = await context.newPage();

  // Scenario 1: Open / while logged out -> Public landing page appears
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('h1', { timeout: 15000 });
  await page.waitForTimeout(600);
  const landingUrl = new URL(page.url()).pathname;
  const landingHeading = (await page.locator('h1').textContent())?.trim();
  const signInLinkVisible = await page.locator('header a[href="/auth/login"]').first().isVisible();
  const signUpLinkVisible = await page.locator('header a[href="/auth/signup"]').first().isVisible();
  await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/auth-flow-landing-desktop.png') });
  results.scenario1_openRootLoggedOut = {
    url: landingUrl,
    heading: landingHeading,
    signInLinkVisible,
    signUpLinkVisible,
    passed: landingUrl === '/' && signInLinkVisible && signUpLinkVisible,
  };

  // Scenario 6: Open studio URL (/studio) while logged out -> Redirect to Sign In
  await page.goto(`${BASE_URL}/studio`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('input[type="email"]', { timeout: 15000 });
  const redirectedToLoginUrl = page.url();
  results.scenario6_studioLoggedOutRedirect = {
    url: redirectedToLoginUrl,
    passed: redirectedToLoginUrl.includes('/auth/login') && redirectedToLoginUrl.includes('redirectTo=%2Fstudio'),
  };

  // Scenario 2: Click Sign In from Landing Page -> Sign-in page opens
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.locator('header a[href="/auth/login"]').first().click();
  await page.waitForSelector('#auth-heading', { timeout: 15000 });
  await page.waitForTimeout(400);
  const loginHeading = (await page.locator('#auth-heading').textContent())?.trim();
  await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/auth-flow-signin-desktop.png') });
  results.scenario2_clickSignIn = {
    url: new URL(page.url()).pathname,
    heading: loginHeading,
    passed: new URL(page.url()).pathname === '/auth/login' && loginHeading === 'Sign in to ORIX Studio',
  };

  // Scenario 3: Successful login -> Studio opens
  await page.locator('input[name="email"]').fill('engineer@orix.studio');
  await page.locator('input[name="password"]').fill('correct-password');
  await Promise.all([
    page.waitForURL('**/studio', { timeout: 15000 }),
    page.locator('button[type="submit"]').click(),
  ]);
  await page.waitForSelector('#intro textarea', { timeout: 15000 });
  await page.waitForTimeout(600);
  const studioHeading = (await page.locator('#intro h1').textContent())?.trim();
  await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/auth-flow-studio-desktop.png') });
  results.scenario3_loginOpensStudio = {
    url: new URL(page.url()).pathname,
    studioHeading,
    passed: new URL(page.url()).pathname === '/studio' && studioHeading === "Let's build and prototype.",
  };

  // Scenario 7: Refresh studio while logged in -> Session remains valid
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('#intro textarea', { timeout: 15000 });
  results.scenario7_refreshStudioPersists = {
    url: new URL(page.url()).pathname,
    passed: new URL(page.url()).pathname === '/studio',
  };

  // Scenario 10: Open landing page (/) while already authenticated -> Redirects to /studio without loop
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('#intro textarea', { timeout: 15000 });
  results.scenario10_openLandingWhileAuthed = {
    url: new URL(page.url()).pathname,
    passed: new URL(page.url()).pathname === '/studio',
  };

  // Scenario 8: Logout -> Return to public landing page
  await Promise.all([
    page.waitForURL(`${BASE_URL}/`, { timeout: 15000 }),
    page.locator('aside button[title="Sign out"]').click(),
  ]);
  await page.waitForSelector('header a[href="/auth/login"]', { timeout: 15000 });
  results.scenario8_logoutReturnsLanding = {
    url: new URL(page.url()).pathname,
    signInVisible: await page.locator('header a[href="/auth/login"]').first().isVisible(),
    passed: new URL(page.url()).pathname === '/' && (await page.locator('header a[href="/auth/login"]').first().isVisible()),
  };

  // Scenario 4: Click Sign Up from Landing Page -> Registration page opens
  await page.locator('header a[href="/auth/signup"]').first().click();
  await page.waitForSelector('#auth-heading', { timeout: 15000 });
  await page.waitForTimeout(400);
  const signupHeading = (await page.locator('#auth-heading').textContent())?.trim();
  await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/auth-flow-signup-desktop.png') });
  results.scenario4_clickSignUp = {
    url: new URL(page.url()).pathname,
    heading: signupHeading,
    passed: new URL(page.url()).pathname === '/auth/signup' && signupHeading === 'Create your ORIX Studio account',
  };

  // Scenario 5a: Verification-pending signup shows verification status message cleanly
  await page.locator('input[name="email"]').fill('verify-user@orix.studio');
  await page.locator('input[name="password"]').fill('securePass123');
  await page.locator('input[name="confirmPassword"]').fill('securePass123');
  await page.locator('button[type="submit"]').click();
  const verificationBanner = await page.waitForSelector('[role="status"]', { timeout: 15000 });
  const verificationText = (await verificationBanner.textContent())?.trim();

  // Scenario 5b: Instant-session signup redirects to Studio (/studio)
  await page.goto(`${BASE_URL}/auth/signup`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('input[name="email"]', { timeout: 15000 });
  await page.locator('input[name="email"]').fill('new-builder@orix.studio');
  await page.locator('input[name="password"]').fill('securePass123');
  await page.locator('input[name="confirmPassword"]').fill('securePass123');
  await Promise.all([
    page.waitForURL('**/studio', { timeout: 15000 }),
    page.locator('button[type="submit"]').click(),
  ]);
  await page.waitForSelector('#intro textarea', { timeout: 15000 });
  results.scenario5_signupFlow = {
    verificationPendingShown: Boolean(verificationText?.includes('confirmation link')),
    instantSessionRedirectedToStudio: new URL(page.url()).pathname === '/studio',
    passed: Boolean(verificationText?.includes('confirmation link')) && new URL(page.url()).pathname === '/studio',
  };

  // Logout cleanly before Scenario 9
  await Promise.all([
    page.waitForURL(`${BASE_URL}/`, { timeout: 15000 }),
    page.locator('aside button[title="Sign out"]').click(),
  ]);

  // Scenario 9: Expired session -> Securely redirect to authentication when visiting /studio, and no loop on /
  const expiredPayload = Buffer.from(JSON.stringify(['expired_jwt_token', 'expired_refresh'])).toString('base64');
  await context.addCookies([
    { name: 'sb-127-auth-token', value: expiredPayload, domain: '127.0.0.1', path: '/' },
  ]);
  await page.goto(`${BASE_URL}/studio`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('#auth-heading', { timeout: 15000 });
  const expiredStudioRedirect = page.url();

  await context.addCookies([
    { name: 'sb-127-auth-token', value: expiredPayload, domain: '127.0.0.1', path: '/' },
  ]);
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('header a[href="/auth/login"]', { timeout: 15000 });
  const expiredRootUrl = new URL(page.url()).pathname;

  results.scenario9_expiredSession = {
    studioRedirectedTo: expiredStudioRedirect,
    rootUrlWithoutLoop: expiredRootUrl,
    passed: expiredStudioRedirect.includes('/auth/login') && expiredRootUrl === '/',
  };

  await context.close();
  return results;
}

async function runMobileScenarios(browser) {
  const results = {};
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    localStorage.setItem('bolt_onboarding_completed', 'true');
  });
  const page = await context.newPage();

  // 1. Mobile Landing
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('h1', { timeout: 15000 });
  await page.waitForTimeout(500);
  const mobileOverflowLanding = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/auth-flow-landing-mobile.png') });

  // 2. Mobile Sign In -> Login -> Studio
  await page.locator('header a[href="/auth/login"]:visible').first().click();
  await page.waitForSelector('#auth-heading', { timeout: 15000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/auth-flow-signin-mobile.png') });

  await page.locator('input[name="email"]').fill('mobile@orix.studio');
  await page.locator('input[name="password"]').fill('correct-password');
  await Promise.all([
    page.waitForURL('**/studio', { timeout: 15000 }),
    page.locator('button[type="submit"]').click(),
  ]);
  await page.waitForSelector('#intro textarea', { timeout: 15000 });
  await page.waitForTimeout(500);
  const mobileOverflowStudio = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/auth-flow-studio-mobile.png') });

  // 3. Mobile Sign Up (after logout via account or sidebar)
  await page.goto(`${BASE_URL}/account`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('button:has-text("Sign out")', { timeout: 15000 });
  await Promise.all([
    page.waitForURL(`${BASE_URL}/`, { timeout: 15000 }),
    page.locator('button:has-text("Sign out")').click(),
  ]);

  await page.goto(`${BASE_URL}/auth/signup`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForSelector('#auth-heading', { timeout: 15000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.resolve('docs/orix-architecture/screenshots/auth-flow-signup-mobile.png') });

  results.mobile = {
    landingOverflow: mobileOverflowLanding,
    studioOverflow: mobileOverflowStudio,
    passed: !mobileOverflowLanding && !mobileOverflowStudio,
  };

  await context.close();
  return results;
}

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

  const desktop = await runDesktopScenarios(browser);
  const mobile = await runMobileScenarios(browser);

  await browser.close();
  const output = { desktop, mobile };
  console.log('AUTH_FLOW_VERIFICATION:', JSON.stringify(output, null, 2));

  const allPassed =
    Object.values(desktop).every((item) => item.passed) &&
    mobile.mobile.passed;

  if (!allPassed) {
    throw new Error('One or more auth flow scenarios failed verification.');
  }
}

main().catch((err) => {
  console.error('E2E auth verification failed:', err);
  process.exit(1);
});
