import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME } from '~/lib/stores/theme';

function parseCssVarsFromBlock(scssContent: string, selectorRegex: RegExp): Record<string, string> {
  const match = scssContent.match(selectorRegex);

  if (!match?.[1]) {
    throw new Error(`Could not find selector block matching ${selectorRegex}`);
  }

  const vars: Record<string, string> = {};
  const varPattern = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;

  let varMatch: RegExpExecArray | null;

  while ((varMatch = varPattern.exec(match[1])) !== null) {
    vars[varMatch[1]] = varMatch[2].trim();
  }

  return vars;
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = hex.replace('#', '').trim();

  if (!/^[0-9a-f]{6}$/i.test(normalized)) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }

  return [
    parseInt(normalized.slice(0, 2), 16),
    parseInt(normalized.slice(2, 4), 16),
    parseInt(normalized.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const channels = hexToRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);

  return (lighter + 0.05) / (darker + 0.05);
}

describe('design tokens', () => {
  const tokensScss = fs.readFileSync(path.resolve(__dirname, 'tokens.scss'), 'utf8');
  const darkVars = parseCssVarsFromBlock(tokensScss, /:root,\s*:root\[data-theme='dark'\]\s*\{([\s\S]*?)\}/);
  const lightVars = parseCssVarsFromBlock(tokensScss, /:root\[data-theme='light'\]\s*\{([\s\S]*?)\}/);

  it('defaults to dark theme and matches the design specification palette', () => {
    expect(DEFAULT_THEME).toBe('dark');

    expect(darkVars['--orix-bg']).toBe('#0E1A1F');
    expect(darkVars['--orix-panel']).toBe('#13232A');
    expect(darkVars['--orix-raised']).toBe('#1A2E36');
    expect(darkVars['--orix-border']).toBe('#25404A');
    expect(darkVars['--orix-text']).toBe('#E6F1EF');
    expect(darkVars['--orix-text-muted']).toBe('#8FA9A8');
    expect(darkVars['--orix-accent']).toBe('#34D1B6');
    expect(darkVars['--orix-on-accent']).toBe('#062421');

    expect(lightVars['--orix-bg']).toBe('#F5F9F8');
    expect(lightVars['--orix-panel']).toBe('#FFFFFF');
    expect(lightVars['--orix-raised']).toBe('#EAF2F0');
    expect(lightVars['--orix-border']).toBe('#D7E5E2');
    expect(lightVars['--orix-text']).toBe('#112031');
    expect(lightVars['--orix-text-muted']).toBe('#52686B');
    expect(lightVars['--orix-accent']).toBe('#1A7F6E');
    expect(lightVars['--orix-on-accent']).toBe('#FFFFFF');
  });

  it('defines radius scale, focus ring, and self-hosted Geist fonts without external font CDN', () => {
    expect(darkVars['--orix-radius-control']).toBe('6px');
    expect(darkVars['--orix-radius-panel']).toBe('10px');
    expect(darkVars['--orix-radius-dialog']).toBe('14px');
    expect(darkVars['--orix-focus-ring-width']).toBe('2px');
    expect(darkVars['--orix-focus-ring-offset']).toBe('2px');
    expect(darkVars['--orix-font-sans']).toContain('Geist Variable');
    expect(darkVars['--orix-font-mono']).toContain('Geist Mono Variable');

    const rootTsx = fs.readFileSync(path.resolve(__dirname, '../root.tsx'), 'utf8');
    expect(rootTsx).toContain('@fontsource-variable/geist');
    expect(rootTsx).toContain('@fontsource-variable/geist-mono');
    expect(rootTsx).not.toContain('fonts.googleapis.com');
  });

  const requiredPairs: Array<[string, string]> = [
    ['--orix-text', '--orix-bg'],
    ['--orix-text', '--orix-panel'],
    ['--orix-text-muted', '--orix-panel'],
    ['--orix-on-accent', '--orix-accent'],
    ['--orix-error', '--orix-panel'],
    ['--orix-success', '--orix-panel'],
    ['--orix-warning', '--orix-panel'],
  ];

  it.each(requiredPairs)('meets >= 4.5:1 WCAG contrast for %s on %s in dark theme', (fgKey, bgKey) => {
    const ratio = contrastRatio(darkVars[fgKey], darkVars[bgKey]);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it.each(requiredPairs)('meets >= 4.5:1 WCAG contrast for %s on %s in light theme', (fgKey, bgKey) => {
    const ratio = contrastRatio(lightVars[fgKey], lightVars[bgKey]);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
});
