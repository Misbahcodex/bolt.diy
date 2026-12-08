import type { AuthError } from '@supabase/supabase-js';
import { redirect } from 'react-router';
import { assertSameOriginCsrf } from './guard';
import { getAuthUser, sanitizeAuthDestination } from './session';
import { clearSupabaseAuthCookies } from '~/lib/.server/supabase/cookies';
import { createServerSupabaseClient } from '~/lib/.server/supabase/server';
import { SupabaseConfigError } from '~/lib/auth/env';

/**
 * Matches Supabase Auth's default minimum password length without inventing
 * proprietary complexity policies; project-level policies remain enforced by
 * Supabase Auth server-side.
 */
export const SUPABASE_MIN_PASSWORD_LENGTH = 6;

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const CALLBACK_ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'Authentication was cancelled or denied.',
  otp_expired: 'This verification link has expired. Please request a new one.',
  invalid_callback: 'This authentication link is invalid or has expired.',
};

export type OAuthProviderId = 'google' | 'github';

export interface AuthFormActionResult {
  error?: string;
  fieldErrors?: {
    email?: string;
    password?: string;
    confirmPassword?: string;
  };
  verificationPending?: {
    email: string;
    message: string;
  };
  recoverySent?: {
    email: string;
    message: string;
  };
  sessionExpired?: boolean;
  values?: {
    email?: string;
  };
}

export interface AuthEntryLoaderData {
  redirectTo: string;
  configError: string | null;
  callbackError: string | null;
  enabledOAuthProviders: OAuthProviderId[];
}

function readServerFlag(key: string, context?: unknown): string | undefined {
  const cfEnv = (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env;
  const cfVal = cfEnv && typeof cfEnv[key] === 'string' ? (cfEnv[key] as string) : undefined;
  const procVal = typeof process !== 'undefined' && process.env ? process.env[key] : undefined;
  return cfVal ?? procVal;
}

export function getEnabledOAuthProviders(context?: unknown): OAuthProviderId[] {
  const enabled: OAuthProviderId[] = [];

  if (readServerFlag('ORIX_AUTH_GOOGLE_ENABLED', context) === 'true') {
    enabled.push('google');
  }

  if (readServerFlag('ORIX_AUTH_GITHUB_ENABLED', context) === 'true') {
    enabled.push('github');
  }

  return enabled;
}

export async function loadAuthEntryState(request: Request, context?: unknown): Promise<Response> {
  const url = new URL(request.url);
  const rawRedirect = url.searchParams.get('redirectTo') ?? url.searchParams.get('next');
  const redirectTo = sanitizeAuthDestination(rawRedirect, '/studio');
  const rawErrorCode = url.searchParams.get('error')?.trim() ?? '';
  const callbackError = CALLBACK_ERROR_MESSAGES[rawErrorCode] ?? (rawErrorCode ? CALLBACK_ERROR_MESSAGES.invalid_callback : null);
  const enabledOAuthProviders = getEnabledOAuthProviders(context);

  try {
    const { user, headers } = await getAuthUser(request, context);
    headers.set('Cache-Control', 'private, no-store');

    if (user) {
      return redirect(redirectTo, { headers });
    }

    return Response.json(
      {
        redirectTo,
        configError: null,
        callbackError,
        enabledOAuthProviders,
      } satisfies AuthEntryLoaderData,
      {
        status: 200,
        headers,
      },
    );
  } catch (error) {
    if (error instanceof SupabaseConfigError) {
      console.error('Auth route configuration error:', error.message);

      return Response.json(
        {
          redirectTo,
          configError: error.message,
          callbackError: null,
          enabledOAuthProviders,
        } satisfies AuthEntryLoaderData,
        {
          status: 503,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    }

    throw error;
  }
}

export function mapSupabaseAuthError(
  error: AuthError | { message?: string; code?: string; status?: number } | null | undefined,
  flow: 'login' | 'signup' | 'callback',
): { message: string; status: number } {
  const code = error?.code?.toLowerCase() ?? '';
  const rawMsg = error?.message?.toLowerCase() ?? '';
  const status = typeof error?.status === 'number' ? error.status : 400;

  if (status === 429 || code.includes('rate_limit') || rawMsg.includes('rate limit')) {
    return {
      message: 'Too many authentication attempts. Please wait a moment and try again.',
      status: 429,
    };
  }

  if (flow === 'login') {
    if (code === 'email_not_confirmed' || rawMsg.includes('email not confirmed')) {
      return {
        message: 'Please verify your email address before signing in. Check your inbox for a confirmation link.',
        status: 403,
      };
    }

    if (code === 'invalid_credentials' || rawMsg.includes('invalid login credentials')) {
      return {
        message: 'Invalid email or password. Please check your credentials and try again.',
        status: 401,
      };
    }

    return {
      message: 'Unable to sign in right now. Please try again.',
      status: status >= 400 && status < 500 ? status : 400,
    };
  }

  if (flow === 'signup') {
    if (
      code === 'user_already_exists' ||
      code === 'email_exists' ||
      rawMsg.includes('already registered') ||
      rawMsg.includes('already exists')
    ) {
      return {
        message: 'An account with this email already exists. Try signing in instead.',
        status: 409,
      };
    }

    if (code === 'weak_password' || rawMsg.includes('password')) {
      return {
        message: error?.message || `Password must be at least ${SUPABASE_MIN_PASSWORD_LENGTH} characters.`,
        status: 400,
      };
    }

    if (code === 'email_address_invalid' || rawMsg.includes('invalid email')) {
      return {
        message: 'Please enter a valid email address.',
        status: 400,
      };
    }

    return {
      message: 'Unable to create your account right now. Please try again.',
      status: status >= 400 && status < 500 ? status : 400,
    };
  }

  return {
    message: 'This verification link is invalid or has expired. Please request a new one.',
    status: 400,
  };
}

async function handleOAuthStartPost(
  formData: FormData,
  request: Request,
  context?: unknown,
): Promise<Response> {
  const url = new URL(request.url);
  const rawProvider = String(formData.get('provider') ?? '').trim().toLowerCase();
  const redirectTo = sanitizeAuthDestination(
    String(formData.get('redirectTo') ?? ''),
    sanitizeAuthDestination(url.searchParams.get('redirectTo'), '/studio'),
  );
  const enabledProviders = getEnabledOAuthProviders(context);

  if ((rawProvider !== 'google' && rawProvider !== 'github') || !enabledProviders.includes(rawProvider)) {
    return Response.json(
      { error: 'The requested sign-in provider is not configured.' } satisfies AuthFormActionResult,
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const { supabase, headers } = createServerSupabaseClient(request, context);
    headers.set('Cache-Control', 'private, no-store');

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: rawProvider,
      options: {
        redirectTo: `${url.origin}/auth/callback?next=${encodeURIComponent(redirectTo)}`,
      },
    });

    if (error || !data?.url) {
      return Response.json(
        { error: 'Unable to initiate single sign-on right now. Please try again.' } satisfies AuthFormActionResult,
        { status: 400, headers },
      );
    }

    return redirect(data.url, { headers });
  } catch (error) {
    if (error instanceof SupabaseConfigError) {
      return Response.json(
        { error: error.message } satisfies AuthFormActionResult,
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    throw error;
  }
}

export async function handleLoginPost(request: Request, context?: unknown): Promise<Response> {
  assertSameOriginCsrf(request);

  const formData = await request.formData();

  if (String(formData.get('intent') ?? '') === 'oauth') {
    return handleOAuthStartPost(formData, request, context);
  }

  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const redirectTo = sanitizeAuthDestination(
    String(formData.get('redirectTo') ?? ''),
    sanitizeAuthDestination(new URL(request.url).searchParams.get('redirectTo'), '/studio'),
  );

  const fieldErrors: AuthFormActionResult['fieldErrors'] = {};

  if (!email) {
    fieldErrors.email = 'Email address is required.';
  } else if (!EMAIL_FORMAT_REGEX.test(email)) {
    fieldErrors.email = 'Please enter a valid email address.';
  }

  if (!password) {
    fieldErrors.password = 'Password is required.';
  }

  if (fieldErrors.email || fieldErrors.password) {
    return Response.json(
      {
        error: 'Please correct the highlighted fields.',
        fieldErrors,
        values: { email },
      } satisfies AuthFormActionResult,
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const { supabase, headers } = createServerSupabaseClient(request, context);
    headers.set('Cache-Control', 'private, no-store');

    const { error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
      const mapped = mapSupabaseAuthError(error, 'login');
      return Response.json(
        {
          error: mapped.message,
          values: { email },
        } satisfies AuthFormActionResult,
        { status: mapped.status, headers },
      );
    }

    // Authoritative server-side verification after sign-in
    const { data: verified, error: verifyError } = await supabase.auth.getUser();

    if (verifyError || !verified?.user) {
      return Response.json(
        {
          error: 'Authentication could not be verified. Please try again.',
          values: { email },
        } satisfies AuthFormActionResult,
        { status: 401, headers },
      );
    }

    return redirect(redirectTo, { headers });
  } catch (error) {
    if (error instanceof SupabaseConfigError) {
      console.error('Login configuration error:', error.message);

      return Response.json(
        { error: error.message, values: { email } } satisfies AuthFormActionResult,
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    throw error;
  }
}

export async function handleSignupPost(request: Request, context?: unknown): Promise<Response> {
  assertSameOriginCsrf(request);

  const url = new URL(request.url);
  const formData = await request.formData();

  if (String(formData.get('intent') ?? '') === 'oauth') {
    return handleOAuthStartPost(formData, request, context);
  }

  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const confirmPassword = String(formData.get('confirmPassword') ?? '');
  const redirectTo = sanitizeAuthDestination(
    String(formData.get('redirectTo') ?? ''),
    sanitizeAuthDestination(url.searchParams.get('redirectTo'), '/studio'),
  );

  const fieldErrors: AuthFormActionResult['fieldErrors'] = {};

  if (!email) {
    fieldErrors.email = 'Email address is required.';
  } else if (!EMAIL_FORMAT_REGEX.test(email)) {
    fieldErrors.email = 'Please enter a valid email address.';
  }

  if (!password) {
    fieldErrors.password = 'Password is required.';
  } else if (password.length < SUPABASE_MIN_PASSWORD_LENGTH) {
    fieldErrors.password = `Password must be at least ${SUPABASE_MIN_PASSWORD_LENGTH} characters.`;
  }

  if (!confirmPassword) {
    fieldErrors.confirmPassword = 'Please confirm your password.';
  } else if (password && confirmPassword !== password) {
    fieldErrors.confirmPassword = 'Passwords do not match.';
  }

  if (fieldErrors.email || fieldErrors.password || fieldErrors.confirmPassword) {
    return Response.json(
      {
        error: 'Please correct the highlighted fields.',
        fieldErrors,
        values: { email },
      } satisfies AuthFormActionResult,
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const { supabase, headers } = createServerSupabaseClient(request, context);
    headers.set('Cache-Control', 'private, no-store');

    const emailRedirectTo = `${url.origin}/auth/callback?next=${encodeURIComponent(redirectTo)}`;
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo },
    });

    if (error) {
      const mapped = mapSupabaseAuthError(error, 'signup');
      return Response.json(
        {
          error: mapped.message,
          values: { email },
        } satisfies AuthFormActionResult,
        { status: mapped.status, headers },
      );
    }

    /*
     * When Supabase has email enumeration protection enabled, repeated signUp calls
     * for an existing confirmed user can return a synthetic user with `identities: []`.
     */
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return Response.json(
        {
          error: 'An account with this email may already exist. Try signing in or check your inbox.',
          values: { email },
        } satisfies AuthFormActionResult,
        { status: 409, headers },
      );
    }

    if (data.session) {
      const { data: verified, error: verifyError } = await supabase.auth.getUser();

      if (verifyError || !verified?.user) {
        return Response.json(
          {
            error: 'Account created, but session verification failed. Please sign in.',
            values: { email },
          } satisfies AuthFormActionResult,
          { status: 401, headers },
        );
      }

      return redirect(redirectTo, { headers });
    }

    return Response.json(
      {
        verificationPending: {
          email,
          message: `We sent a confirmation link to ${email}. Please verify your email address before signing in.`,
        },
        values: { email },
      } satisfies AuthFormActionResult,
      { status: 200, headers },
    );
  } catch (error) {
    if (error instanceof SupabaseConfigError) {
      console.error('Signup configuration error:', error.message);

      return Response.json(
        { error: error.message, values: { email } } satisfies AuthFormActionResult,
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    throw error;
  }
}

export interface AuthCallbackLoaderData {
  error: string | null;
  configError: string | null;
}

export async function handleAuthCallback(request: Request, context?: unknown): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code')?.trim();
  const tokenHash = url.searchParams.get('token_hash')?.trim();
  const typeParam = url.searchParams.get('type')?.trim();
  const oauthError = url.searchParams.get('error')?.trim();
  const defaultNext = typeParam === 'recovery' ? '/auth/reset-password' : '/studio';
  const safeNext = sanitizeAuthDestination(
    url.searchParams.get('next') ?? url.searchParams.get('redirectTo') ?? (typeParam === 'recovery' ? '/auth/reset-password' : null),
    defaultNext,
    { allowPaths: ['/auth/reset-password'] },
  );

  if (oauthError) {
    const mapped = mapSupabaseAuthError({ code: oauthError }, 'callback');
    const message = CALLBACK_ERROR_MESSAGES[oauthError] ?? mapped.message;

    return Response.json(
      { error: message, configError: null } satisfies AuthCallbackLoaderData,
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!code && !(tokenHash && typeParam)) {
    return Response.json(
      {
        error: 'Missing verification code. Please sign in or request a new link.',
        configError: null,
      } satisfies AuthCallbackLoaderData,
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const { supabase, headers, cookieAdapter } = createServerSupabaseClient(request, context);
    headers.set('Cache-Control', 'private, no-store');

    let exchangeError: AuthError | null = null;

    if (code) {
      const result = await supabase.auth.exchangeCodeForSession(code);
      exchangeError = result.error;
    } else if (tokenHash && typeParam && typeof supabase.auth.verifyOtp === 'function') {
      const result = await supabase.auth.verifyOtp({
        token_hash: tokenHash,
        type: typeParam as 'recovery' | 'signup' | 'email' | 'magiclink',
      });
      exchangeError = result.error;
    }

    if (exchangeError) {
      clearSupabaseAuthCookies(request, cookieAdapter);
      const mapped = mapSupabaseAuthError(exchangeError, 'callback');

      return Response.json(
        { error: mapped.message, configError: null } satisfies AuthCallbackLoaderData,
        { status: 400, headers },
      );
    }

    // Authoritative server-side verification via getUser()
    const { data: verified, error: verifyError } = await supabase.auth.getUser();

    if (verifyError || !verified?.user) {
      clearSupabaseAuthCookies(request, cookieAdapter);

      return Response.json(
        {
          error: 'Could not verify your authenticated session. Please sign in again.',
          configError: null,
        } satisfies AuthCallbackLoaderData,
        { status: 401, headers },
      );
    }

    return redirect(safeNext, { headers });
  } catch (error) {
    if (error instanceof SupabaseConfigError) {
      console.error('Auth callback configuration error:', error.message);

      return Response.json(
        { error: null, configError: error.message } satisfies AuthCallbackLoaderData,
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    throw error;
  }
}

export async function handleForgotPasswordPost(request: Request, context?: unknown): Promise<Response> {
  assertSameOriginCsrf(request);

  const url = new URL(request.url);
  const formData = await request.formData();
  const email = String(formData.get('email') ?? '').trim();

  if (!email) {
    return Response.json(
      {
        error: 'Please correct the highlighted fields.',
        fieldErrors: { email: 'Email address is required.' },
        values: { email },
      } satisfies AuthFormActionResult,
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!EMAIL_FORMAT_REGEX.test(email)) {
    return Response.json(
      {
        error: 'Please correct the highlighted fields.',
        fieldErrors: { email: 'Please enter a valid email address.' },
        values: { email },
      } satisfies AuthFormActionResult,
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const { supabase, headers } = createServerSupabaseClient(request, context);
    headers.set('Cache-Control', 'private, no-store');

    const redirectTo = `${url.origin}/auth/callback?next=${encodeURIComponent('/auth/reset-password')}`;
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });

    if (error) {
      const status = typeof error.status === 'number' ? error.status : 400;

      if (status === 429 || error.code?.toLowerCase().includes('rate_limit')) {
        return Response.json(
          {
            error: 'Too many password reset requests. Please wait a moment and try again.',
            values: { email },
          } satisfies AuthFormActionResult,
          { status: 429, headers },
        );
      }
    }

    // Always return a generic confirmation message to prevent account/email enumeration.
    return Response.json(
      {
        recoverySent: {
          email,
          message: `If an account exists for ${email}, we sent a password recovery link. Check your inbox and spam folder.`,
        },
        values: { email },
      } satisfies AuthFormActionResult,
      { status: 200, headers },
    );
  } catch (error) {
    if (error instanceof SupabaseConfigError) {
      console.error('Forgot password configuration error:', error.message);

      return Response.json(
        { error: error.message, values: { email } } satisfies AuthFormActionResult,
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    throw error;
  }
}

export interface ResetPasswordLoaderData {
  hasSession: boolean;
  configError: string | null;
  tokenError: string | null;
}

export async function loadResetPasswordState(request: Request, context?: unknown): Promise<Response> {
  try {
    const { user, headers } = await getAuthUser(request, context);
    headers.set('Cache-Control', 'private, no-store');

    if (!user) {
      return Response.json(
        {
          hasSession: false,
          configError: null,
          tokenError: 'Your password reset link is invalid or has expired. Please request a new recovery link.',
        } satisfies ResetPasswordLoaderData,
        { status: 401, headers },
      );
    }

    return Response.json(
      {
        hasSession: true,
        configError: null,
        tokenError: null,
      } satisfies ResetPasswordLoaderData,
      { status: 200, headers },
    );
  } catch (error) {
    if (error instanceof SupabaseConfigError) {
      console.error('Reset password configuration error:', error.message);

      return Response.json(
        {
          hasSession: false,
          configError: error.message,
          tokenError: null,
        } satisfies ResetPasswordLoaderData,
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    throw error;
  }
}

export async function handleResetPasswordPost(request: Request, context?: unknown): Promise<Response> {
  assertSameOriginCsrf(request);

  const formData = await request.formData();
  const password = String(formData.get('password') ?? '');
  const confirmPassword = String(formData.get('confirmPassword') ?? '');

  const fieldErrors: AuthFormActionResult['fieldErrors'] = {};

  if (!password) {
    fieldErrors.password = 'New password is required.';
  } else if (password.length < SUPABASE_MIN_PASSWORD_LENGTH) {
    fieldErrors.password = `Password must be at least ${SUPABASE_MIN_PASSWORD_LENGTH} characters.`;
  }

  if (!confirmPassword) {
    fieldErrors.confirmPassword = 'Please confirm your new password.';
  } else if (password && confirmPassword !== password) {
    fieldErrors.confirmPassword = 'Passwords do not match.';
  }

  if (fieldErrors.password || fieldErrors.confirmPassword) {
    return Response.json(
      {
        error: 'Please correct the highlighted fields.',
        fieldErrors,
      } satisfies AuthFormActionResult,
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const { user, supabase, headers } = await getAuthUser(request, context);
    headers.set('Cache-Control', 'private, no-store');

    if (!user) {
      return Response.json(
        {
          sessionExpired: true,
          error: 'Your password reset session has expired. Please request a new recovery link.',
        } satisfies AuthFormActionResult,
        { status: 401, headers },
      );
    }

    const { error } = await supabase.auth.updateUser({ password });

    if (error) {
      const code = error.code?.toLowerCase() ?? '';
      const rawMsg = error.message?.toLowerCase() ?? '';
      const status = typeof error.status === 'number' ? error.status : 400;

      if (code === 'same_password' || rawMsg.includes('should be different')) {
        return Response.json(
          { error: 'Your new password must be different from your previous password.' } satisfies AuthFormActionResult,
          { status: 400, headers },
        );
      }

      if (status === 429 || code.includes('rate_limit')) {
        return Response.json(
          { error: 'Too many attempts. Please wait a moment and try again.' } satisfies AuthFormActionResult,
          { status: 429, headers },
        );
      }

      return Response.json(
        { error: error.message || 'Unable to update password right now. Please request a new link.' } satisfies AuthFormActionResult,
        { status: status >= 400 && status < 500 ? status : 400, headers },
      );
    }

    return redirect('/studio', { headers });
  } catch (error) {
    if (error instanceof SupabaseConfigError) {
      console.error('Reset password configuration error:', error.message);

      return Response.json(
        { error: error.message } satisfies AuthFormActionResult,
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    throw error;
  }
}
