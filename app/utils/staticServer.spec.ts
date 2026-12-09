import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildStaticServerCommand,
  createStaticRequestHandler,
  isStaticServerCommand,
  STATIC_PREVIEW_PORT,
} from './staticServer';

function rawHttpGet(
  port: number,
  requestPath: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: requestPath, method: 'GET' }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });

    req.on('error', reject);
    req.end();
  });
}

describe('createStaticRequestHandler', () => {
  let rootDir: string;
  let outsideSecretFile: string;
  let server: http.Server;
  let port: number;

  beforeEach(async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'orix-static-test-'));
    rootDir = path.join(parent, 'project');
    fs.mkdirSync(rootDir, { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'index.html'), '<!doctype html><html><body><h1>Home</h1></body></html>');
    fs.writeFileSync(path.join(rootDir, 'style.css'), 'body { color: red; }');
    fs.writeFileSync(path.join(rootDir, 'app.js'), 'console.log("hi");');
    fs.writeFileSync(path.join(rootDir, 'data.json'), '{"ok":true}');
    fs.writeFileSync(path.join(rootDir, 'icon.svg'), '<svg></svg>');
    fs.writeFileSync(path.join(rootDir, 'logo.png'), 'png');
    fs.writeFileSync(path.join(rootDir, 'photo.jpg'), 'jpg');
    fs.writeFileSync(path.join(rootDir, 'hero.webp'), 'webp');
    fs.writeFileSync(path.join(rootDir, 'font.woff2'), 'woff2');

    outsideSecretFile = path.join(parent, 'secret.txt');
    fs.writeFileSync(outsideSecretFile, 'TOP_SECRET_OUTSIDE_ROOT');

    server = http.createServer(createStaticRequestHandler(rootDir));
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address();
    port = typeof address === 'object' && address ? address.port : 0;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(path.dirname(rootDir), { recursive: true, force: true });
  });

  it('serves "/" as index.html with text/html and static assets with expected Content-Types', async () => {
    const home = await rawHttpGet(port, '/');
    expect(home.status).toBe(200);
    expect(home.headers['content-type']).toMatch(/^text\/html/);
    expect(home.body).toContain('<h1>Home</h1>');

    const cases: Array<[string, RegExp, string?]> = [
      ['/style.css', /^text\/css/, 'body { color: red; }'],
      ['/app.js', /^application\/javascript/, 'console.log("hi");'],
      ['/data.json', /^application\/json/, '{"ok":true}'],
      ['/icon.svg', /^image\/svg\+xml/],
      ['/logo.png', /^image\/png/],
      ['/photo.jpg', /^image\/jpeg/],
      ['/hero.webp', /^image\/webp/],
      ['/font.woff2', /^font\/woff2/],
    ];

    for (const [reqPath, expectedMime, expectedBody] of cases) {
      const response = await rawHttpGet(port, reqPath);
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toMatch(expectedMime);

      if (expectedBody) {
        expect(response.body).toBe(expectedBody);
      }
    }
  });

  it('blocks path traversal and never leaks files outside the project root', async () => {
    const etcPasswd = await rawHttpGet(port, '/../../etc/passwd');
    expect([403, 404]).toContain(etcPasswd.status);
    expect(etcPasswd.body).not.toContain('root:');

    const siblingSecret = await rawHttpGet(port, '/../secret.txt');
    expect([403, 404]).toContain(siblingSecret.status);
    expect(siblingSecret.body).not.toContain('TOP_SECRET_OUTSIDE_ROOT');

    const encodedTraversal = await rawHttpGet(port, '/%2e%2e/secret.txt');
    expect([403, 404]).toContain(encodedTraversal.status);
    expect(encodedTraversal.body).not.toContain('TOP_SECRET_OUTSIDE_ROOT');
  });

  it('returns 404 for unknown paths', async () => {
    const missing = await rawHttpGet(port, '/missing-page.html');
    expect(missing.status).toBe(404);
  });
});

describe('buildStaticServerCommand', () => {
  it('builds a node -e inline command binding 0.0.0.0 on port 3000 without writing project files', () => {
    const command = buildStaticServerCommand();
    expect(command.startsWith('node -e ')).toBe(true);
    expect(isStaticServerCommand(command)).toBe(true);
    expect(STATIC_PREVIEW_PORT).toBe(3000);

    const b64Match = /Buffer\.from\('([^']+)'/.exec(command);
    expect(b64Match).not.toBeNull();

    const script = Buffer.from(b64Match![1], 'base64').toString('utf8');
    expect(script).toContain('0.0.0.0');
    expect(script).toContain('3000');
    expect(() => new vm.Script(script)).not.toThrow();
  });
});
