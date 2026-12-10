import { afterEach, describe, expect, it, vi } from 'vitest';
import { validatePublicHttpUrl, webFetch } from './webTools.server';

describe('validatePublicHttpUrl SSRF protections', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects private, multicast, broadcast, CGNAT, metadata, zero, integer/hex/octal, IPv6, and userinfo URLs', () => {
    const blockedUrls = [
      'http://224.0.0.1/multicast',
      'http://239.255.255.250:1900/upnp',
      'http://255.255.255.255/broadcast',
      'http://0.0.0.0/',
      'http://100.64.0.1/cgnat',
      'http://169.254.169.254/latest/meta-data/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://0177.0.0.1/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[fe80::1]/',
      'http://user:pass@example.com/',
      'https://user@example.com/',
      'ftp://example.com/file',
      'file:///etc/passwd',
    ];

    for (const url of blockedUrls) {
      expect(() => validatePublicHttpUrl(url), `expected ${url} to be rejected`).toThrow();
    }
  });

  it('allows normal public HTTP and HTTPS URLs', () => {
    expect(validatePublicHttpUrl('https://example.com/docs').hostname).toBe('example.com');
    expect(validatePublicHttpUrl('http://1.1.1.1/').hostname).toBe('1.1.1.1');
  });

  it('rejects a redirect pointing to a private or multicast address', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1/internal' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(webFetch('https://example.com/start')).rejects.toThrow(/Private, local, and reserved/i);
  });
});
