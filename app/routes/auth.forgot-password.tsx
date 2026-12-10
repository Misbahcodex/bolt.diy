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
import { EmailField } from '~/components/auth/AuthFormFields';
import { AuthLayout } from '~/components/auth/AuthLayout';
import { Button } from '~/components/ui/Button';
import {
  handleForgotPasswordPost,
  loadAuthEntryState,
  type AuthEntryLoaderData,
  type AuthFormActionResult,
} from '~/lib/.server/auth/handlers';

export const meta: MetaFunction = () => [
  { title: 'Forgot password | ORIX Studio' },
  { name: 'description', content: 'Request a password reset link for your ORIX Studio account.' },
];

export async function loader({ request, context }: LoaderFunctionArgs) {
  return loadAuthEntryState(request, context);
}

export async function action({ request, context }: ActionFunctionArgs) {
  return handleForgotPasswordPost(request, context);
}

export default function AuthForgotPasswordPage() {
  const { configError } = useLoaderData<AuthEntryLoaderData>();
  const actionData = useActionData<AuthFormActionResult>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';

  const [email, setEmail] = useState(actionData?.values?.email ?? '');
  const [clientError, setClientError] = useState<string | undefined>(undefined);
  const emailRef = useRef<HTMLInputElement>(null);

  const emailError = clientError ?? actionData?.fieldErrors?.email;
  const bannerError = configError ?? actionData?.error;

  useEffect(() => {
    if (actionData?.fieldErrors?.email) {
      emailRef.current?.focus();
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

    if (nextEmailError) {
      event.preventDefault();
      setClientError(nextEmailError);
      emailRef.current?.focus();
    }
  };

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter your email address and we will send you a secure recovery link."
      error={bannerError}
      statusMessage={actionData?.recoverySent?.message}
      footer={
        <div className="flex flex-col items-center gap-2">
          <div>
            Remember your password?{' '}
            <Link
              to="/auth/login"
              className="font-medium text-[var(--orix-accent)] hover:underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] rounded"
            >
              Back to Sign in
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
      {actionData?.recoverySent ? (
        <div className="space-y-4 text-sm text-[var(--orix-text-muted)]">
          <p className="leading-relaxed">
            Follow the recovery link in your email to choose a new password for{' '}
            <span className="font-medium text-[var(--orix-text)]">{actionData.recoverySent.email}</span>.
          </p>
          <Link
            to="/auth/login"
            className="inline-flex h-11 w-full items-center justify-center rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] px-4 text-sm font-medium text-[var(--orix-text)] hover:bg-[var(--orix-panel)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]"
          >
            Return to Sign in
          </Link>
        </div>
      ) : (
        <Form method="post" noValidate onSubmit={handleSubmit} className="space-y-4">
          <EmailField
            ref={emailRef}
            value={email}
            error={emailError}
            onChange={(val) => {
              setEmail(val);

              if (clientError) {
                setClientError(undefined);
              }
            }}
            onBlur={(val) => {
              if (val.trim()) {
                setClientError(validateEmailValue(val));
              }
            }}
          />

          <Button
            type="submit"
            disabled={isSubmitting || Boolean(configError)}
            className="mt-2 h-11 w-full rounded-[var(--orix-radius-control)] !bg-[var(--orix-accent)] border border-[var(--orix-border)] text-sm font-medium !text-[var(--orix-on-accent)] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] disabled:opacity-60"
          >
            {isSubmitting ? 'Sending link…' : 'Send recovery link'}
          </Button>
        </Form>
      )}
    </AuthLayout>
  );
}
