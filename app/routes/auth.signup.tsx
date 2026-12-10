import { useEffect, useRef, useState } from 'react';
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
  type MetaFunction,
} from 'react-router';
import { EmailField, PasswordField } from '~/components/auth/AuthFormFields';
import { AuthLayout } from '~/components/auth/AuthLayout';
import { Button } from '~/components/ui/Button';
import {
  handleSignupPost,
  loadAuthEntryState,
  type AuthEntryLoaderData,
  type AuthFormActionResult,
} from '~/lib/.server/auth/handlers';

const MIN_PASSWORD_LENGTH = 6;

export const meta: MetaFunction = () => [
  { title: 'Create account | ORIX Studio' },
  { name: 'description', content: 'Create an ORIX Studio account.' },
];

export async function loader({ request, context }: LoaderFunctionArgs) {
  return loadAuthEntryState(request, context);
}

export async function action({ request, context }: ActionFunctionArgs) {
  return handleSignupPost(request, context);
}

export default function AuthSignupPage() {
  const { redirectTo, configError, enabledOAuthProviders = [] } = useLoaderData<AuthEntryLoaderData>();
  const actionData = useActionData<AuthFormActionResult>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';

  const [email, setEmail] = useState(actionData?.values?.email ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [clientErrors, setClientErrors] = useState<{
    email?: string;
    password?: string;
    confirmPassword?: string;
  }>({});

  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);

  const emailError = clientErrors.email ?? actionData?.fieldErrors?.email;
  const passwordError = clientErrors.password ?? actionData?.fieldErrors?.password;
  const confirmPasswordError = clientErrors.confirmPassword ?? actionData?.fieldErrors?.confirmPassword;
  const bannerError = configError ?? actionData?.error;

  useEffect(() => {
    if (actionData?.fieldErrors?.email) {
      emailRef.current?.focus();
    } else if (actionData?.fieldErrors?.password) {
      passwordRef.current?.focus();
    } else if (actionData?.fieldErrors?.confirmPassword) {
      confirmPasswordRef.current?.focus();
    }
  }, [actionData]);

  const validateEmailValue = (value: string): string | undefined => {
    const trimmed = value.trim();

    if (!trimmed) {
      return 'Email address is required.';
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return 'Please enter a valid email address.';
    }

    return undefined;
  };

  const validatePasswordValue = (value: string): string | undefined => {
    if (!value) {
      return 'Password is required.';
    }

    if (value.length < MIN_PASSWORD_LENGTH) {
      return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
    }

    return undefined;
  };

  const validateConfirmValue = (confirmVal: string, passVal: string): string | undefined => {
    if (!confirmVal) {
      return 'Please confirm your password.';
    }

    if (confirmVal !== passVal) {
      return 'Passwords do not match.';
    }

    return undefined;
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    const nextEmailError = validateEmailValue(email);
    const nextPasswordError = validatePasswordValue(password);
    const nextConfirmError = validateConfirmValue(confirmPassword, password);

    if (nextEmailError || nextPasswordError || nextConfirmError) {
      event.preventDefault();
      setClientErrors({
        email: nextEmailError,
        password: nextPasswordError,
        confirmPassword: nextConfirmError,
      });

      if (nextEmailError) {
        emailRef.current?.focus();
      } else if (nextPasswordError) {
        passwordRef.current?.focus();
      } else {
        confirmPasswordRef.current?.focus();
      }
    }
  };

  const loginHref =
    redirectTo && redirectTo !== '/studio' && redirectTo !== '/'
      ? `/auth/login?redirectTo=${encodeURIComponent(redirectTo)}`
      : '/auth/login';

  return (
    <AuthLayout
      title="Create your ORIX Studio account"
      subtitle="Start building full-stack apps with AI."
      error={bannerError}
      statusMessage={actionData?.verificationPending?.message}
      footer={
        <div className="flex flex-col items-center gap-2">
          <div>
            Already have an account?{' '}
            <Link
              to={loginHref}
              className="font-medium text-[var(--orix-accent)] hover:underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] rounded"
            >
              Sign in
            </Link>
          </div>
          <div>
            <Link
              to="/"
              className="text-xs text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] transition-colors"
            >
              ← Back to ORIX Studio Landing Page
            </Link>
          </div>
        </div>
      }
    >
      {actionData?.verificationPending ? (
        <div className="space-y-4 text-sm text-[var(--orix-text-muted)]">
          <p>
            Once you click the verification link in your inbox, your session will activate automatically and redirect
            you back to ORIX Studio.
          </p>
          <Link
            to={loginHref}
            className="inline-flex h-11 w-full items-center justify-center rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] px-4 text-sm font-medium text-[var(--orix-text)] hover:bg-[var(--orix-panel)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]"
          >
            Return to Sign in
          </Link>
        </div>
      ) : (
        <Form method="post" noValidate onSubmit={handleSubmit} className="space-y-4">
          <input type="hidden" name="redirectTo" value={redirectTo} />

          <EmailField
            ref={emailRef}
            value={email}
            error={emailError}
            onChange={(val) => {
              setEmail(val);

              if (clientErrors.email) {
                setClientErrors((prev) => ({ ...prev, email: undefined }));
              }
            }}
            onBlur={(val) => {
              if (val.trim()) {
                setClientErrors((prev) => ({ ...prev, email: validateEmailValue(val) }));
              }
            }}
          />

          <PasswordField
            ref={passwordRef}
            id="password"
            name="password"
            label="Password"
            autoComplete="new-password"
            enterKeyHint="next"
            minLength={MIN_PASSWORD_LENGTH}
            helperText={`Minimum ${MIN_PASSWORD_LENGTH} characters.`}
            value={password}
            error={passwordError}
            onChange={(val) => {
              setPassword(val);

              if (clientErrors.password) {
                setClientErrors((prev) => ({ ...prev, password: undefined }));
              }

              if (clientErrors.confirmPassword && confirmPassword === val) {
                setClientErrors((prev) => ({ ...prev, confirmPassword: undefined }));
              }
            }}
            onBlur={(val) => {
              if (val) {
                setClientErrors((prev) => ({ ...prev, password: validatePasswordValue(val) }));
              }
            }}
          />

          <PasswordField
            ref={confirmPasswordRef}
            id="confirmPassword"
            name="confirmPassword"
            label="Confirm password"
            autoComplete="new-password"
            enterKeyHint="done"
            minLength={MIN_PASSWORD_LENGTH}
            value={confirmPassword}
            error={confirmPasswordError}
            onChange={(val) => {
              setConfirmPassword(val);

              if (clientErrors.confirmPassword && val === password) {
                setClientErrors((prev) => ({ ...prev, confirmPassword: undefined }));
              }
            }}
            onBlur={(val) => {
              if (val) {
                setClientErrors((prev) => ({ ...prev, confirmPassword: validateConfirmValue(val, password) }));
              }
            }}
          />

          <Button
            type="submit"
            disabled={isSubmitting || Boolean(configError)}
            className="mt-2 h-11 w-full rounded-[var(--orix-radius-control)] !bg-[var(--orix-accent)] border border-[var(--orix-border)] text-sm font-medium !text-[var(--orix-on-accent)] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] disabled:opacity-60"
          >
            {isSubmitting ? 'Creating account…' : 'Create account'}
          </Button>
        </Form>
      )}

      {!actionData?.verificationPending && enabledOAuthProviders.length > 0 && (
        <div className="mt-5 pt-5 border-t border-[var(--orix-border)] space-y-2.5">
          <p className="text-center text-xs text-[var(--orix-text-muted)]">Or continue with</p>
          <div className="grid grid-cols-1 gap-2">
            {enabledOAuthProviders.map((provider) => (
              <Form key={provider} method="post">
                <input type="hidden" name="intent" value="oauth" />
                <input type="hidden" name="provider" value={provider} />
                <input type="hidden" name="redirectTo" value={redirectTo} />
                <Button
                  type="submit"
                  disabled={isSubmitting || Boolean(configError)}
                  className="h-10 w-full rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] !bg-[var(--orix-raised)] text-sm font-medium !text-[var(--orix-text)] hover:!bg-[var(--orix-panel)]"
                >
                  Continue with {provider === 'github' ? 'GitHub' : 'Google'}
                </Button>
              </Form>
            ))}
          </div>
        </div>
      )}
    </AuthLayout>
  );
}
