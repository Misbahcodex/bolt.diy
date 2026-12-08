import { redirect, type LoaderFunctionArgs } from 'react-router';

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const target = url.search ? `/${url.search}` : '/';
  return redirect(target, { status: 302 });
}
