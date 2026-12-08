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
              className="font-medium text-[#D4ECDD] hover:text-[#F8FFFE] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DB7B0] rounded"
            >
              Back to Sign in
            </Link>
          </div>
          <div>
            <Link to="/" className="text-xs text-[#95b8b2] hover:text-[#F8FFFE] transition-colors">
              ← Back to ORIX Studio Landing Page
            </Link>
          </div>
        </div>
      }
    >
      {actionData?.recoverySent ? (
        <div className="space-y-4 text-sm text-[#A9BBC2]">
          <p className="leading-relaxed">
            Follow the recovery link in your email to choose a new password for{' '}
            <span className="font-medium text-[#F8FFFE]">{actionData.recoverySent.email}</span>.
          </p>
          <Link
            to="/auth/login"
            className="inline-flex h-11 w-full items-center justify-center rounded-lg border border-[#2B414B] bg-[#152D35] px-4 text-sm font-medium text-[#F8FFFE] hover:bg-[#1B303B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DB7B0]"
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
            className="mt-2 h-11 w-full rounded-lg !bg-gradient-to-r !from-[#345B63] !to-[#152D35] border border-[#D4ECDD]/40 text-sm font-medium !text-[#F8FFFE] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-[#7DB7B0] disabled:opacity-60"
          >
            {isSubmitting ? 'Sending link…' : 'Send recovery link'}
          </Button>
        </Form>
      )}
    </AuthLayout>
  );
}
