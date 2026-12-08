import { useStore } from '@nanostores/react';
import tailwindReset from '@unocss/reset/tailwind-compat.css?url';
import xtermStyles from '@xterm/xterm/css/xterm.css?url';
import { useEffect } from 'react';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteError,
  type LinksFunction,
} from 'react-router';
import { cssTransition, ToastContainer } from 'react-toastify';
import reactToastifyStyles from 'react-toastify/dist/ReactToastify.css?url';
import { ClientOnly } from 'remix-utils/client-only';
import { PerformanceMonitor } from './components/debug/PerformanceMonitor';
import { journeys, observeWebVitals } from './lib/performance/metrics';
import { prebootWebContainer } from './lib/performance/webcontainer-optimizer';
import { logStore } from './lib/stores/logs';
import { getThemeMode, themeStore, type Theme } from './lib/stores/theme';
import globalStyles from './styles/index.scss?url';
import { stripIndents } from './utils/stripIndent';

import 'virtual:uno.css';

const toastAnimation = cssTransition({
  enter: 'animated fadeInRight',
  exit: 'animated fadeOutRight',
});

export const links: LinksFunction = () => [
  {
    rel: 'icon',
    href: '/favicon.svg',
    type: 'image/svg+xml',
  },
  {
    rel: 'manifest',
    href: '/manifest.json',
  },
  {
    rel: 'apple-touch-icon',
    href: '/apple-touch-icon.png',
  },

  // Preload critical styles for faster FCP
  { rel: 'preload', href: tailwindReset, as: 'style' },
  { rel: 'preload', href: globalStyles, as: 'style' },
  { rel: 'stylesheet', href: reactToastifyStyles },
  { rel: 'stylesheet', href: tailwindReset },
  { rel: 'stylesheet', href: globalStyles },
  { rel: 'stylesheet', href: xtermStyles },
  {
    rel: 'preconnect',
    href: 'https://fonts.googleapis.com',
  },
  {
    rel: 'preconnect',
    href: 'https://fonts.gstatic.com',
    crossOrigin: 'anonymous',
  },
  {
    rel: 'preload',
    href: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap',
    as: 'style',
  },
  {
    rel: 'stylesheet',
    href: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap',
  },
  {
    rel: 'preconnect',
    href: 'https://unpkg.com',
  },
  {
    rel: 'dns-prefetch',
    href: 'https://unpkg.com',
  },

  // Prefetch WebContainer API for faster bootup
  {
    rel: 'modulepreload',
    href: 'https://unpkg.com/@webcontainer/api@1.6.5-internal.2/dist/index.js',
  },
];

const inlineThemeCode = stripIndents`
  setTutorialKitTheme();

  function setTutorialKitTheme() {
    try {
      const options = JSON.parse(localStorage.getItem('bolt_interface_options') || '{}');
      const root = document.documentElement;
      root.dataset.accentIntensity = String(typeof options.accentIntensity === 'number' ? options.accentIntensity : 50);
      root.style.setProperty('--interface-accent-strength', String(typeof options.accentIntensity === 'number' ? options.accentIntensity : 50) + '%');
      root.dataset.cornerRadius = ['sharp', 'soft', 'round'].includes(options.cornerRadius) ? options.cornerRadius : 'soft';
      root.dataset.compactMode = String(Boolean(options.compactMode));
      root.dataset.animatedTransitions = String(options.animatedTransitions !== false);
    } catch {}
    let colorTheme = localStorage.getItem('bolt_theme');

    if (!colorTheme || colorTheme === 'system') {
      colorTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    const mode = colorTheme === 'dark' || colorTheme.startsWith('dark-') ? 'dark' : 'light';
    document.querySelector('html')?.setAttribute('data-theme', mode);
    document.querySelector('html')?.setAttribute('data-color-theme', colorTheme === 'dark' ? 'dark' : colorTheme);
  }
`;

export function Layout({ children }: { children: React.ReactNode }) {
  const theme = useStore(themeStore);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('bolt_theme');
      if (stored && (stored === 'dark' || stored === 'light' || stored === 'system') && stored !== themeStore.get()) {
        themeStore.set(stored as Theme);
        return;
      }
    }

    const resolvedMode = getThemeMode(theme);
    document.documentElement.setAttribute('data-theme', resolvedMode);
    document.documentElement.setAttribute('data-color-theme', theme === 'system' ? resolvedMode : (theme === 'dark' ? 'dark' : theme));
  }, [theme]);

  const currentMode = getThemeMode(theme);

  // The theme script applies saved browser preferences before hydration.
  return (
    <html
      lang="en"
      suppressHydrationWarning
      data-theme={currentMode}
      data-color-theme={theme === 'system' ? currentMode : (theme === 'dark' ? 'dark' : theme)}
      className="w-full h-full"
    >
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
        <script dangerouslySetInnerHTML={{ __html: inlineThemeCode }} />
      </head>
      <body className="w-full h-full">
        {/*
          The app boots a WebContainer and reads IndexedDB/localStorage, so it is
          genuinely client-only. `ClientOnly` renders `fallback` on the server and
          on the first client render (keeping hydration in sync), then swaps in the
          real tree once mounted.
        */}
        <ClientOnly fallback={<div className="w-full h-full" />}>
          {() => <DndProvider backend={HTML5Backend}>{children}</DndProvider>}
        </ClientOnly>
        <ToastContainer
          closeButton={({ closeToast }) => {
            return (
              <button className="Toastify__close-button" onClick={closeToast}>
                <div className="i-ph:x text-lg" />
              </button>
            );
          }}
          icon={({ type }) => {
            switch (type) {
              case 'success': {
                return <div className="i-ph:check-bold text-bolt-elements-icon-success text-2xl" />;
              }
              case 'error': {
                return <div className="i-ph:warning-circle-bold text-bolt-elements-icon-error text-2xl" />;
              }
            }

            return undefined;
          }}
          position="bottom-right"
          pauseOnFocusLoss
          transition={toastAnimation}
          autoClose={3000}
        />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  const theme = useStore(themeStore);

  useEffect(() => {
    // Mark app launch start
    journeys.appLaunch.start();
    journeys.appLaunch.reactHydrated();

    logStore.logSystem('Application initialized', {
      theme,
      platform: navigator.platform,
      userAgent: navigator.userAgent,
      timestamp: new Date().toISOString(),
    });

    // Start Web Vitals observation
    observeWebVitals();

    // Pre-boot WebContainer in background
    prebootWebContainer();

    // Initialize debug logging with improved error handling
    import('./utils/debugLogger')
      .then(({ debugLogger }) => {
        /*
         * The debug logger initializes itself and starts disabled by default
         * It will only start capturing when enableDebugMode() is called
         */
        const status = debugLogger.getStatus();
        logStore.logSystem('Debug logging ready', {
          initialized: status.initialized,
          capturing: status.capturing,
          enabled: status.enabled,
        });
      })
      .catch((error) => {
        logStore.logError('Failed to initialize debug logging', error);
      });

    // Mark app as interactive
    journeys.appLaunch.interactive({
      theme,
      performance: {
        navigation: performance.getEntriesByType('navigation')[0],
      },
    });
  }, []);

  /*
   * React Router applies the root route's `Layout` export itself, wrapping this
   * component. Rendering `<Layout>` here as well would nest a second
   * `<html>/<head>/<body>` inside the first, which React reports as invalid DOM
   * nesting and duplicate-element mounts. Remix v2 required the explicit wrap;
   * React Router 8 does not.
   */
  return (
    <>
      <Outlet />
      <PerformanceMonitor />
    </>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const title = status === 404 ? 'Page Not Found' : 'Something went wrong';
  const message = isRouteErrorResponse(error)
    ? error.statusText || 'The requested resource could not be loaded.'
    : 'An unexpected application error occurred. Please try refreshing or return to ORIX Studio.';

  return (
    <main className="orix-landing-canvas min-h-screen w-full flex flex-col items-center justify-center px-4 py-12 text-center">
      <div className="orix-spotlight-top" />
      <div className="relative z-10 max-w-md w-full orix-landing-card p-8 space-y-5">
        <div className="orix-landing-badge mx-auto">
          <span>Error {status}</span>
        </div>
        <h1 className="text-2xl font-bold text-[var(--orix-landing-text-primary)]">{title}</h1>
        <p className="text-sm text-[var(--orix-landing-text-muted)] leading-relaxed">{message}</p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <a href="/" className="orix-landing-btn-primary !px-5 !py-2.5 !text-sm">
            Landing Page
          </a>
          <a href="/studio" className="orix-landing-btn-secondary !px-5 !py-2.5 !text-sm">
            Open Studio
          </a>
        </div>
      </div>
    </main>
  );
}
