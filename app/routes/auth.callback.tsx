import { Link, useLoaderData, type LoaderFunctionArgs, type MetaFunction } from 'react-router';
import { AuthLayout } from '~/components/auth/AuthLayout';
import { handleAuthCallback, type AuthCallbackLoaderData } from '~/lib/.server/auth/handlers';

export const meta: MetaFunction = () => [
  { title: 'Authentication callback | ORIX Studio' },
  { name: 'description', content: 'Completing ORIX Studio authentication.' },
];

export async function loader({ request, context }: LoaderFunctionArgs) {
  return handleAuthCallback(request, context);
}

export default function AuthCallbackPage() {
  const { error, configError } = useLoaderData<AuthCallbackLoaderData>();
  const displayError = configError ?? error ?? 'Authentication verification could not be completed.';

  return (
    <AuthLayout
      title="Authentication incomplete"
      subtitle="We could not complete your sign-in verification."
      error={displayError}
    >
      <div className="space-y-3">
        <Link
          to="/auth/login"
          className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-gradient-to-r from-[#345B63] to-[#152D35] border border-[#D4ECDD]/40 px-4 text-sm font-medium text-[#F8FFFE] hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DB7B0]"
        >
          Back to Sign in
        </Link>
        <Link
          to="/auth/signup"
          className="inline-flex h-11 w-full items-center justify-center rounded-lg border border-[#2B414B] bg-[#152D35] px-4 text-sm font-medium text-[#F8FFFE] hover:bg-[#1B303B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DB7B0]"
        >
          Create a new account
        </Link>
      </div>
    </AuthLayout>
  );
}
