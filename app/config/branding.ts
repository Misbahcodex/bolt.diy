/**
 * ORIX Studio — Centralized Branding Configuration
 *
 * S1-BRAND-01: Single source of truth for product identity, names,
 * descriptions, and links across the ORIX Studio application.
 */

export const BRANDING = {
  /** Full official product name */
  name: 'ORIX Studio',

  /** Short brand name used in compact spaces */
  shortName: 'ORIX',

  /** AI Assistant entity name */
  assistantName: 'ORIX AI',

  /** Embedded development terminal name */
  terminalName: 'ORIX Terminal',

  /** Workspace environment name */
  workspaceName: 'ORIX Workspace',

  /** Official product description */
  description: 'AI-powered application and website development workspace',

  /** Brand organization / project */
  organization: 'ORIX',

  /** Logo asset paths */
  assets: {
    favicon: '/favicon.svg',
    faviconIco: '/favicon.ico',
    logo: '/logo.svg',
    logoLight: '/logo-light.png',
    logoDark: '/logo-dark.png',
    appleTouchIcon: '/apple-touch-icon.png',
    socialPreview: '/social_preview_index.jpg',
  },

  /** Customer-facing help, docs, and support links */
  links: {
    /** Documentation URL or internal route */
    docs: '/docs',

    /** Customer support or help destination */
    support: '/support',

    /** Issue / bug report destination */
    bugReport: '/support/bug-report',

    /** Upstream GitHub reference (maintained for legal and technical compliance) */
    upstreamGithub: 'https://github.com/stackblitz-labs/bolt.diy',
  },

  /** Default browser metadata */
  meta: {
    defaultTitle: 'ORIX Studio',
    titleTemplate: '%s | ORIX Studio',
    defaultDescription: 'AI-powered application and website development workspace',
  },
} as const;

export type BrandingConfig = typeof BRANDING;
export default BRANDING;
