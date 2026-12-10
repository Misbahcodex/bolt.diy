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
  handleLoginPost,
  loadAuthEntryState,
  type AuthEntryLoaderData,
  type AuthFormActionResult,
} from '~/lib/.server/auth/handlers';

export const meta: MetaFunction = () => [
  { title: 'Sign in | ORIX Studio' },
  { name: 'description', content: 'Sign in to your ORIX Studio workspace.' },
];

export async function loader({ request, context }: LoaderFunctionArgs) {
  return loadAuthEntryState(request, context);
}

export async function action({ request, context }: ActionFunctionArgs) {
  return handleLoginPost(request, context);
}

export default function AuthLoginPage() {
  const { redirectTo, configError, callbackError, enabledOAuthProviders = [] } = useLoaderData<AuthEntryLoaderData>();

  const actionData = useActionData<AuthFormActionResult>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';

  const [email, setEmail] = useState(actionData?.values?.email ?? '');
  const [password, setPassword] = useState('');
  const [clientErrors, setClientErrors] = useState<{ email?: string; password?: string }>({});

  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const emailError = clientErrors.email ?? actionData?.fieldErrors?.email;
  const passwordError = clientErrors.password ?? actionData?.fieldErrors?.password;
  const bannerError = configError ?? actionData?.error ?? callbackError;

  useEffect(() => {
    if (actionData?.fieldErrors?.email) {
      emailRef.current?.focus();
    } else if (actionData?.fieldErrors?.password) {
      passwordRef.current?.focus();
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

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    const nextEmailError = validateEmailValue(email);
    const nextPasswordError = password ? undefined : 'Password is required.';

    if (nextEmailError || nextPasswordError) {
      event.preventDefault();
      setClientErrors({ email: nextEmailError, password: nextPasswordError });

      if (nextEmailError) {
        emailRef.current?.focus();
      } else {
        passwordRef.current?.focus();
      }
    }
  };

  const signupHref =
    redirectTo && redirectTo !== '/studio'
      ? `/auth/signup?redirectTo=${encodeURIComponent(redirectTo)}`
      : '/auth/signup';

  return (
    <AuthLayout
      title="Sign in to ORIX Studio"
      subtitle="Enter your account credentials to open your workspace."
      error={bannerError}
      footer={
        <div className="flex flex-col items-center gap-2">
          <div>
            Don&apos;t have an account?{' '}
            <Link
              to={signupHref}
              className="font-medium text-[var(--orix-accent)] hover:underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] rounded"
            >
              Create an account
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
          autoComplete="current-password"
          enterKeyHint="done"
          value={password}
          error={passwordError}
          onChange={(val) => {
            setPassword(val);

            if (clientErrors.password) {
              setClientErrors((prev) => ({ ...prev, password: undefined }));
            }
          }}
        />

        <div className="flex justify-end">
          <Link
            to="/auth/forgot-password"
            className="text-xs font-medium text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] rounded"
          >
            Forgot password?
          </Link>
        </div>

        <Button
          type="submit"
          disabled={isSubmitting || Boolean(configError)}
          className="mt-2 h-11 w-full rounded-[var(--orix-radius-control)] !bg-[var(--orix-accent)] border border-[var(--orix-border)] text-sm font-medium !text-[var(--orix-on-accent)] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] disabled:opacity-60"
        >
          {isSubmitting ? 'Signing in…' : 'Sign in'}
        </Button>
      </Form>

      {enabledOAuthProviders.length > 0 && (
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
