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
import { PasswordField } from '~/components/auth/AuthFormFields';
import { AuthLayout } from '~/components/auth/AuthLayout';
import { Button } from '~/components/ui/Button';
import {
  handleResetPasswordPost,
  loadResetPasswordState,
  type AuthFormActionResult,
  type ResetPasswordLoaderData,
} from '~/lib/.server/auth/handlers';

const MIN_PASSWORD_LENGTH = 6;

export const meta: MetaFunction = () => [
  { title: 'Set new password | ORIX Studio' },
  { name: 'description', content: 'Choose a new password for your ORIX Studio account.' },
];

export async function loader({ request, context }: LoaderFunctionArgs) {
  return loadResetPasswordState(request, context);
}

export async function action({ request, context }: ActionFunctionArgs) {
  return handleResetPasswordPost(request, context);
}

export default function AuthResetPasswordPage() {
  const { hasSession, configError, tokenError } = useLoaderData<ResetPasswordLoaderData>();
  const actionData = useActionData<AuthFormActionResult>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [clientErrors, setClientErrors] = useState<{ password?: string; confirmPassword?: string }>({});

  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);

  const passwordError = clientErrors.password ?? actionData?.fieldErrors?.password;
  const confirmPasswordError = clientErrors.confirmPassword ?? actionData?.fieldErrors?.confirmPassword;
  const isInvalidOrExpired = !hasSession || Boolean(actionData?.sessionExpired);
  const bannerError = configError ?? actionData?.error ?? tokenError;

  useEffect(() => {
    if (actionData?.fieldErrors?.password) {
      passwordRef.current?.focus();
    } else if (actionData?.fieldErrors?.confirmPassword) {
      confirmPasswordRef.current?.focus();
    }
  }, [actionData]);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    const nextPasswordError = !password
      ? 'New password is required.'
      : password.length < MIN_PASSWORD_LENGTH
        ? `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
        : undefined;
    const nextConfirmError = !confirmPassword
      ? 'Please confirm your new password.'
      : confirmPassword !== password
        ? 'Passwords do not match.'
        : undefined;

    if (nextPasswordError || nextConfirmError) {
      event.preventDefault();
      setClientErrors({ password: nextPasswordError, confirmPassword: nextConfirmError });

      if (nextPasswordError) {
        passwordRef.current?.focus();
      } else {
        confirmPasswordRef.current?.focus();
      }
    }
  };

  return (
    <AuthLayout
      title="Set a new password"
      subtitle="Choose a strong new password to secure your ORIX Studio workspace."
      error={bannerError}
      footer={
        <div className="flex flex-col items-center gap-2">
          <div>
            <Link to="/auth/login" className="font-medium text-[var(--orix-accent)] hover:underline underline-offset-4">
              Back to Sign in
            </Link>
          </div>
        </div>
      }
    >
      {isInvalidOrExpired ? (
        <div className="space-y-3">
          <Link
            to="/auth/forgot-password"
            className="inline-flex h-11 w-full items-center justify-center rounded-[var(--orix-radius-control)] bg-[var(--orix-accent)] border border-[var(--orix-border)] px-4 text-sm font-medium text-[var(--orix-on-accent)] hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]"
          >
            Request a new recovery link
          </Link>
          <Link
            to="/auth/login"
            className="inline-flex h-11 w-full items-center justify-center rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] px-4 text-sm font-medium text-[var(--orix-text)] hover:bg-[var(--orix-panel)]"
          >
            Return to Sign in
          </Link>
        </div>
      ) : (
        <Form method="post" noValidate onSubmit={handleSubmit} className="space-y-4">
          <PasswordField
            ref={passwordRef}
            id="password"
            name="password"
            label="New password"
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
            }}
          />

          <PasswordField
            ref={confirmPasswordRef}
            id="confirmPassword"
            name="confirmPassword"
            label="Confirm new password"
            autoComplete="new-password"
            enterKeyHint="done"
            minLength={MIN_PASSWORD_LENGTH}
            value={confirmPassword}
            error={confirmPasswordError}
            onChange={(val) => {
              setConfirmPassword(val);

              if (clientErrors.confirmPassword) {
                setClientErrors((prev) => ({ ...prev, confirmPassword: undefined }));
              }
            }}
          />

          <Button
            type="submit"
            disabled={isSubmitting || Boolean(configError)}
            className="mt-2 h-11 w-full rounded-[var(--orix-radius-control)] !bg-[var(--orix-accent)] border border-[var(--orix-border)] text-sm font-medium !text-[var(--orix-on-accent)] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] disabled:opacity-60"
          >
            {isSubmitting ? 'Updating password…' : 'Update password'}
          </Button>
        </Form>
      )}
    </AuthLayout>
  );
}
