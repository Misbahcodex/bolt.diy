import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import AccountPage from './account';
import AuthCallbackPage from './auth.callback';
import AuthForgotPasswordPage from './auth.forgot-password';
import AuthLoginPage from './auth.login';
import AuthResetPasswordPage from './auth.reset-password';
import AuthSignupPage from './auth.signup';

describe('ORIX auth UI components (DOM rendering & accessibility)', () => {
  it('renders /auth/login with accessible labels, autofill attributes, password toggle, and signup link', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/auth/login',
          Component: AuthLoginPage,
          HydrateFallback: () => null,
          loader: () => ({ redirectTo: '/account', configError: null, callbackError: null }),
        },
      ],
      { initialEntries: ['/auth/login'] },
    );

    render(<RouterProvider router={router} />);

    const emailInput = (await screen.findByLabelText('Email address')) as HTMLInputElement;
    const passwordInput = screen.getByLabelText('Password') as HTMLInputElement;
    const toggleBtn = screen.getByRole('button', { name: 'Show password' });
    const submitBtn = screen.getByRole('button', { name: 'Sign in' });

    expect(emailInput.type).toBe('email');
    expect(emailInput.getAttribute('autocomplete')).toBe('username');
    expect(emailInput.getAttribute('aria-invalid')).toBe('false');
    expect(passwordInput.type).toBe('password');
    expect(passwordInput.getAttribute('autocomplete')).toBe('current-password');

    fireEvent.click(toggleBtn);
    expect(passwordInput.type).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide password' }).getAttribute('aria-pressed')).toBe('true');

    // Empty submission shows field validation without submitting
    fireEvent.click(submitBtn);
    expect(screen.getByText('Email address is required.')).toBeDefined();
    expect(screen.getByText('Password is required.')).toBeDefined();
    expect(emailInput.getAttribute('aria-invalid')).toBe('true');

    const signupLink = screen.getByRole('link', { name: 'Create an account' });
    expect(signupLink.getAttribute('href')).toBe('/auth/signup?redirectTo=%2Faccount');
  });

  it('renders /auth/signup and validates password mismatch and minimum length cleanly', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/auth/signup',
          Component: AuthSignupPage,
          HydrateFallback: () => null,
          loader: () => ({ redirectTo: '/', configError: null, callbackError: null }),
        },
      ],
      { initialEntries: ['/auth/signup'] },
    );

    render(<RouterProvider router={router} />);

    const emailInput = (await screen.findByLabelText('Email address')) as HTMLInputElement;
    const passwordInput = screen.getByLabelText('Password') as HTMLInputElement;
    const confirmInput = screen.getByLabelText('Confirm password') as HTMLInputElement;

    expect(passwordInput.getAttribute('autocomplete')).toBe('new-password');
    expect(confirmInput.getAttribute('autocomplete')).toBe('new-password');

    fireEvent.change(emailInput, { target: { value: 'builder@orix.studio' } });
    fireEvent.change(passwordInput, { target: { value: 'short' } });
    fireEvent.change(confirmInput, { target: { value: 'mismatch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(screen.getByText('Password must be at least 6 characters.')).toBeDefined();
    expect(screen.getByText('Passwords do not match.')).toBeDefined();

    const loginLink = screen.getByRole('link', { name: 'Sign in' });
    expect(loginLink.getAttribute('href')).toBe('/auth/login');
  });

  it('renders /auth/callback error state safely with recovery links', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/auth/callback',
          Component: AuthCallbackPage,
          HydrateFallback: () => null,
          loader: () => ({
            error: 'This verification link is invalid or has expired. Please request a new one.',
            configError: null,
          }),
        },
      ],
      { initialEntries: ['/auth/callback'] },
    );

    render(<RouterProvider router={router} />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('invalid or has expired');
    expect(screen.getByRole('link', { name: 'Back to Sign in' }).getAttribute('href')).toBe('/auth/login');
  });

  it('renders /account with verified user identity and POST logout form', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/account',
          Component: AccountPage,
          HydrateFallback: () => null,
          loader: () => ({
            user: {
              id: 'usr_abc123',
              email: 'founder@orix.studio',
              fullName: 'Founder',
              avatarUrl: null,
              emailConfirmedAt: '2026-11-25T00:00:00Z',
            },
          }),
        },
      ],
      { initialEntries: ['/account'] },
    );

    render(<RouterProvider router={router} />);

    expect(await screen.findByText('founder@orix.studio')).toBeDefined();
    expect(screen.getByText('Verified')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Open Workspace' }).getAttribute('href')).toBe('/studio');
  });

  it('renders forgot-password and reset-password flows and hides OAuth buttons when unconfigured', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/auth/login',
          Component: AuthLoginPage,
          HydrateFallback: () => null,
          loader: () => ({
            redirectTo: '/studio',
            configError: null,
            callbackError: null,
            enabledOAuthProviders: [],
          }),
        },
        {
          path: '/auth/forgot-password',
          Component: AuthForgotPasswordPage,
          HydrateFallback: () => null,
          loader: () => ({
            redirectTo: '/studio',
            configError: null,
            callbackError: null,
            enabledOAuthProviders: [],
          }),
        },
        {
          path: '/auth/reset-password',
          Component: AuthResetPasswordPage,
          HydrateFallback: () => null,
          loader: () => ({
            hasSession: false,
            configError: null,
            tokenError: 'Your password reset link is invalid or has expired. Please request a new recovery link.',
          }),
        },
      ],
      { initialEntries: ['/auth/login'] },
    );

    render(<RouterProvider router={router} />);

    const forgotLink = await screen.findByRole('link', { name: 'Forgot password?' });
    expect(forgotLink.getAttribute('href')).toBe('/auth/forgot-password');
    expect(screen.queryByRole('button', { name: /Continue with Google/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Continue with GitHub/i })).toBeNull();

    await router.navigate('/auth/forgot-password');
    expect(await screen.findByRole('button', { name: 'Send recovery link' })).toBeDefined();

    await router.navigate('/auth/reset-password');
    expect(await screen.findByRole('link', { name: 'Request a new recovery link' })).toBeDefined();
  });
});
