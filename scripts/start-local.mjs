import http from 'http';
import { spawn } from 'child_process';

const mockUser = {
  id: 'usr_dev_local_001',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'dev@orix.studio',
  phone: '',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: { full_name: 'ORIX Developer' },
  created_at: '2026-11-25T00:00:00.000Z',
  updated_at: '2026-11-25T00:00:00.000Z',
  email_confirmed_at: '2026-11-25T00:05:00.000Z',
};

function readBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body));
  });
}

// 1. Mock Supabase Auth Server on port 54321
const mockServer = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  if (req.url?.startsWith('/auth/v1/user')) {
    const auth = req.headers.authorization || '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (!token || token.includes('expired') || token.includes('invalid')) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'JWT expired or missing', code: 'bad_jwt' }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(mockUser));
    return;
  }

  if (req.url?.startsWith('/auth/v1/signup')) {
    const raw = await readBody(req);
    let parsed = {};
    try {
      parsed = JSON.parse(raw || '{}');
    } catch {}

    const email = parsed.email || mockUser.email;
    const pendingUser = {
      ...mockUser,
      id: 'usr_signup_002',
      email,
      identities: [{ id: 'ident_002' }],
      email_confirmed_at: email.startsWith('verify') ? null : '2026-11-25T00:05:00.000Z',
    };

    if (email.startsWith('verify')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ user: pendingUser, session: null }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        access_token: 'mock_jwt_session_token',
        token_type: 'bearer',
        expires_in: 3600,
        refresh_token: 'mock_refresh_token',
        user: pendingUser,
      }),
    );
    return;
  }

  if (req.url?.startsWith('/auth/v1/token')) {
    const raw = await readBody(req);
    let parsed = {};
    try {
      parsed = JSON.parse(raw || '{}');
    } catch {}

    if (parsed.password === 'wrong-password') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid login credentials' }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        access_token: 'mock_jwt_session_token',
        token_type: 'bearer',
        expires_in: 3600,
        refresh_token: 'mock_refresh_token',
        user: { ...mockUser, email: parsed.email || mockUser.email },
      }),
    );
    return;
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({}));
});

mockServer.listen(54321, '127.0.0.1', () => {
  console.log('✓ Mock Local Supabase Auth running on http://127.0.0.1:54321');

  // 2. Start react-router dev server with mock environment
  const env = {
    ...process.env,
    SUPABASE_URL: 'http://127.0.0.1:54321',
    VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.dummy_anon_key_for_local_testing_value',
    VITE_SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.dummy_anon_key_for_local_testing_value',
  };

  const devProcess = spawn('npx', ['react-router', 'dev', '--host', '0.0.0.0', '--port', '5173'], {
    env,
    shell: true,
    stdio: 'inherit',
  });

  devProcess.on('exit', (code) => {
    mockServer.close();
    process.exit(code ?? 0);
  });
});
