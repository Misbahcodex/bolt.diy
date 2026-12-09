import type * as fsTypes from 'node:fs';
import type * as httpTypes from 'node:http';
import type * as pathTypes from 'node:path';

export const STATIC_PREVIEW_PORT = 3000;
export const STATIC_SERVER_MARKER = 'ORIX_STATIC_PREVIEW_SERVER';

export const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

type StaticFs = Pick<typeof fsTypes, 'stat' | 'readFile'>;
type StaticPath = Pick<typeof pathTypes, 'resolve' | 'join' | 'extname' | 'sep'>;

/**
 * Create a Node HTTP request listener serving files from `rootDir` with
 * MIME types and strict path-traversal protection. Keep the function body pure
 * JS (no closure references or TS syntax) because `buildStaticServerCommand`
 * serializes it with `.toString()` for inline `node -e` execution.
 */
export function createStaticRequestHandler(
  rootDir: string,
  mimeTypes: Record<string, string> = STATIC_MIME_TYPES,
  fsMod?: StaticFs,
  pathMod?: StaticPath,
): httpTypes.RequestListener {
  const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  const fs = fsMod || (getBuiltin ? (getBuiltin('node:fs') as StaticFs) : undefined);
  const path = pathMod || (getBuiltin ? (getBuiltin('node:path') as StaticPath) : undefined);

  if (!fs || !path) {
    throw new Error('Node fs and path modules are required for the static server.');
  }

  const resolvedRoot = path.resolve(rootDir);
  const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;

  return (req, res) => {
    const rawUrl = (req.url || '/').split('?')[0].split('#')[0];

    let decodedPath: string;

    try {
      decodedPath = decodeURIComponent(rawUrl);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');

      return;
    }

    if (decodedPath.includes('\0') || decodedPath.split(/[/\\]/).includes('..')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');

      return;
    }

    const relativePath = decodedPath.replace(/^[/\\]+/, '');
    const targetPath = path.resolve(resolvedRoot, relativePath || 'index.html');

    if (targetPath !== resolvedRoot && !targetPath.startsWith(rootPrefix)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');

      return;
    }

    const serveFile = (filePath: string) => {
      fs.readFile(filePath, (readErr, data) => {
        if (readErr) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');

          return;
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = mimeTypes[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(data);
      });
    };

    fs.stat(targetPath, (statErr, stats) => {
      if (statErr) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');

        return;
      }

      serveFile(stats.isDirectory() ? path.join(targetPath, 'index.html') : targetPath);
    });
  };
}

function encodeBase64Utf8(value: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(value, 'utf8').toString('base64');
  }

  const bytes = new TextEncoder().encode(value);

  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

/**
 * Build a self-contained `node -e` command that runs the static preview server
 * inside WebContainer without creating any file inside the user's project.
 */
export function buildStaticServerCommand(port = STATIC_PREVIEW_PORT): string {
  const script = [
    `/* ${STATIC_SERVER_MARKER} */`,
    `const http = require('node:http');`,
    `const fs = require('node:fs');`,
    `const path = require('node:path');`,
    `const MIME_TYPES = ${JSON.stringify(STATIC_MIME_TYPES)};`,
    `const createHandler = ${createStaticRequestHandler.toString()};`,
    `const server = http.createServer(createHandler(process.cwd(), MIME_TYPES, fs, path));`,
    `server.on('error', (err) => { console.error(err && err.message ? err.message : String(err)); process.exit(1); });`,
    `server.listen(${Number(port)}, '0.0.0.0', () => { console.log('Static preview server listening on http://0.0.0.0:${Number(port)}'); });`,
  ].join('\n');

  return `node -e "/* ${STATIC_SERVER_MARKER} */ eval(Buffer.from('${encodeBase64Utf8(script)}','base64').toString('utf8'))"`;
}

export function isStaticServerCommand(command: string): boolean {
  return command.includes(STATIC_SERVER_MARKER);
}
