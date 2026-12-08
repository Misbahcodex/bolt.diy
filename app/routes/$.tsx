import { Link, type LoaderFunctionArgs, type MetaFunction } from 'react-router';
import { PublicPageShell } from '~/components/landing/PublicPageShell';

export const meta: MetaFunction = () => [
  { title: 'Page Not Found | ORIX Studio' },
  { name: 'description', content: 'The requested page could not be found in ORIX Studio.' },
];

export async function loader(_args: LoaderFunctionArgs) {
  return Response.json({ notFound: true }, { status: 404 });
}

export default function NotFoundRoute() {
  return (
    <PublicPageShell
      badge="404 — Not Found"
      title="We couldn’t find that page."
      subtitle="The route you requested does not exist or may have moved."
    >
      <p>
        If you followed an internal link inside ORIX Studio or typed a URL manually, use the actions below to return
        to the public landing page or open your authenticated workspace.
      </p>

      <div className="flex flex-wrap gap-3 pt-2">
        <Link to="/" className="orix-landing-btn-primary !px-5 !py-2.5 !text-sm">
          Back to Landing Page
        </Link>
        <Link to="/studio" className="orix-landing-btn-secondary !px-5 !py-2.5 !text-sm">
          Open ORIX Studio
        </Link>
        <Link to="/support" className="orix-landing-btn-secondary !px-5 !py-2.5 !text-sm">
          Visit Support
        </Link>
      </div>
    </PublicPageShell>
  );
}
