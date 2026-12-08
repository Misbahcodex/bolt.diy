import type { LoaderFunctionArgs } from 'react-router';

function parseSafeEditorOrigin(rawOrigin: string): string | null {
  try {
    const parsed = new URL(rawOrigin);

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    return parsed.origin;
  } catch {
    return null;
  }
}

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const rawOrigin = url.searchParams.get('editorOrigin') || 'https://stackblitz.com';
  const editorOrigin = parseSafeEditorOrigin(rawOrigin);

  if (!editorOrigin) {
    return new Response('Invalid editorOrigin parameter', { status: 400 });
  }

  const htmlContent = `
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Connect to WebContainer</title>
      </head>
      <body>
        <script type="module">
          (async () => {
            const { setupConnect } = await import('https://cdn.jsdelivr.net/npm/@webcontainer/api@latest/dist/connect.js');
            setupConnect({
              editorOrigin: ${JSON.stringify(editorOrigin)}
            });
          })();
        </script>
      </body>
    </html>
  `;

  return new Response(htmlContent, {
    headers: { 'Content-Type': 'text/html' },
  });
}
