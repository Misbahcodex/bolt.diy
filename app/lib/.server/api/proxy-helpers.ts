import type { z } from 'zod';
import { PayloadTooLargeError, RequestAbortedError, RequestTimeoutError, ValidationError } from './errors';
import { readJsonBody } from './read-body';
import { validatePublicHttpUrl } from '~/lib/services/webTools.server';
import type { IProviderSetting } from '~/types/model';

const DEFAULT_PROXY_JSON_MAX_BYTES = 64 * 1024;

export async function readValidatedJsonBody<TSchema extends z.ZodTypeAny>(
  request: Request,
  schema: TSchema,
  options: { maxBytes?: number; invalidMessage?: string } = {},
): Promise<{ ok: true; data: z.infer<TSchema> } | { ok: false; response: Response }> {
  const { maxBytes = DEFAULT_PROXY_JSON_MAX_BYTES, invalidMessage = 'Invalid request payload' } = options;

  let rawBody: unknown;

  try {
    rawBody = await readJsonBody(request, { maxBytes });
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return { ok: false, response: Response.json({ error: error.message }, { status: 413 }) };
    }

    if (error instanceof RequestTimeoutError) {
      return { ok: false, response: Response.json({ error: error.message }, { status: 408 }) };
    }

    if (error instanceof RequestAbortedError) {
      return { ok: false, response: Response.json({ error: error.message }, { status: 499 }) };
    }

    if (error instanceof ValidationError) {
      return { ok: false, response: Response.json({ error: error.message }, { status: 400 }) };
    }

    return { ok: false, response: Response.json({ error: 'Invalid request body' }, { status: 400 }) };
  }

  const parsed = schema.safeParse(rawBody);

  if (!parsed.success) {
    return {
      ok: false,
      response: Response.json({ error: parsed.error.issues[0]?.message ?? invalidMessage }, { status: 400 }),
    };
  }

  return { ok: true, data: parsed.data };
}

export function extractBearerToken(request: Request): string | undefined {
  const authHeader = request.headers.get('Authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return undefined;
  }

  const token = authHeader.slice(7).trim();

  return token.length > 0 ? token : undefined;
}

export function encodeRepoPath(repoFullName: string): { owner: string; repo: string; encodedPath: string } | null {
  const parts = repoFullName.split('/');

  if (parts.length !== 2) {
    return null;
  }

  const [owner, repo] = parts;

  if (!owner || !repo || owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    return null;
  }

  return {
    owner,
    repo,
    encodedPath: `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
  };
}

export function validateByokProviderSettingsBaseUrls(
  providerSettings: Record<string, IProviderSetting> | undefined,
): void {
  if (!providerSettings) {
    return;
  }

  for (const [providerName, setting] of Object.entries(providerSettings)) {
    const rawBaseUrl = setting?.baseUrl?.trim();

    if (!rawBaseUrl) {
      continue;
    }

    try {
      validatePublicHttpUrl(rawBaseUrl);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Invalid provider base URL';
      throw new Error(`Invalid baseUrl for provider ${providerName}: ${reason}`);
    }
  }
}
