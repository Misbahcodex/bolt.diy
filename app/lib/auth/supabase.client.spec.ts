import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SupabaseConfigError } from './env';
import { getBrowserSupabaseClient, resetBrowserSupabaseClientForTests } from './supabase.client';

const mockCreateBrowserClient = vi.fn();

vi.mock('@supabase/ssr', () => ({
  createBrowserClient: (...args: unknown[]) => mockCreateBrowserClient(...args),
}));

describe('browser Supabase client', () => {
  beforeEach(() => {
    resetBrowserSupabaseClientForTests();
    mockCreateBrowserClient.mockReset();
    mockCreateBrowserClient.mockImplementation((url: string, key: string, options: unknown) => ({
      __mockBrowserClient: true,
      url,
      key,
      options,
    }));
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'super-secret-service-role-key-value');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetBrowserSupabaseClientForTests();
  });

  it('reuses a single browser client instance using only public credentials', () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://orixtest.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.public-anon-key');

    const client1 = getBrowserSupabaseClient();
    const client2 = getBrowserSupabaseClient();

    expect(client1).toBe(client2);
    expect(mockCreateBrowserClient).toHaveBeenCalledTimes(1);
    expect(mockCreateBrowserClient).toHaveBeenCalledWith(
      'https://orixtest.supabase.co',
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.public-anon-key',
      { isSingleton: true },
    );

    const serializedCall = JSON.stringify(mockCreateBrowserClient.mock.calls);
    expect(serializedCall).not.toContain('super-secret-service-role-key-value');
  });

  it('fails with a clear configuration error when public credentials are missing or placeholders', () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://your-project-ref.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'your_supabase_anon_key_here');

    expect(() => getBrowserSupabaseClient()).toThrow(SupabaseConfigError);
    expect(() => getBrowserSupabaseClient()).toThrow(/VITE_SUPABASE_URL/);
  });

  it('refuses to leak secret values inside configuration error messages', () => {
    const fakeShortSecret = 'bad_secret_val';
    vi.stubEnv('VITE_SUPABASE_URL', 'https://orixtest.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', fakeShortSecret);

    let thrownMessage = '';

    try {
      getBrowserSupabaseClient();
    } catch (error) {
      thrownMessage = error instanceof Error ? error.message : String(error);
    }

    expect(thrownMessage).toContain('VITE_SUPABASE_ANON_KEY');
    expect(thrownMessage).not.toContain(fakeShortSecret);
  });

  it('throws if invoked outside a browser runtime', () => {
    vi.stubGlobal('window', undefined);

    expect(() =>
      getBrowserSupabaseClient({
        VITE_SUPABASE_URL: 'https://orixtest.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.public-anon-key',
      }),
    ).toThrow(/browser environment/i);
  });
});
