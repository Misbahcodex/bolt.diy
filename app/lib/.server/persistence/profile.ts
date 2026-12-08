import { z } from 'zod';
import { ApiError } from '~/lib/.server/api/errors';
import { createServiceRoleSupabaseClient } from '~/lib/.server/supabase/admin';
import { isSupabaseServiceRoleConfigured } from '~/lib/.server/supabase/env';

export const SAFE_AVATAR_URL_REGEX =
  /^(?:\/avatars\/[a-zA-Z0-9._-]+\.(?:svg|png|jpe?g|webp)|https:\/\/\S+|data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+)$/i;

export const updateProfileSchema = z.object({
  fullName: z.string().trim().max(120).optional(),
  avatarUrl: z
    .string()
    .trim()
    .max(256_000)
    .refine((val) => val === '' || SAFE_AVATAR_URL_REGEX.test(val), 'Invalid or unsafe avatar URL format.')
    .optional(),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .refine((val) => val === '' || /^[A-Z]{2}$/.test(val), 'Country must be a 2-letter ISO code (e.g. PK, US).')
    .optional(),
});

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export interface UserProfileRecord {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  country: string | null;
  planTier: 'free' | 'pro' | 'enterprise';
  updatedAt: string;
}

export interface UserProfileResult {
  configured: boolean;
  profile: UserProfileRecord | null;
}

function mapRow(row: Record<string, unknown>): UserProfileRecord {
  const tier = row.plan_tier;
  return {
    id: String(row.id),
    email: String(row.email ?? ''),
    fullName: row.full_name ? String(row.full_name) : null,
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    country: row.country ? String(row.country) : null,
    planTier: tier === 'pro' || tier === 'enterprise' ? tier : 'free',
    updatedAt: String(row.updated_at ?? ''),
  };
}

export async function getUserProfile(userId: string, context?: unknown): Promise<UserProfileResult> {
  if (!isSupabaseServiceRoleConfigured(context)) {
    return { configured: false, profile: null };
  }

  const supabase = createServiceRoleSupabaseClient(context);
  const { data, error } = await supabase
    .from('profiles')
    .select('id, email, full_name, avatar_url, country, plan_tier, updated_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw new ApiError(`Failed to load user profile: ${error.message}`, { status: 500, code: 'db_error' });
  }

  return {
    configured: true,
    profile: data ? mapRow(data as Record<string, unknown>) : null,
  };
}

export async function updateUserProfile(
  userId: string,
  input: UpdateProfileInput,
  context?: unknown,
): Promise<UserProfileResult> {
  if (!isSupabaseServiceRoleConfigured(context)) {
    throw new ApiError('Profile persistence database is not configured.', {
      status: 503,
      code: 'persistence_unconfigured',
    });
  }

  const patch: Record<string, unknown> = {};
  if (input.fullName !== undefined) {
    patch.full_name = input.fullName || null;
  }
  if (input.avatarUrl !== undefined) {
    patch.avatar_url = input.avatarUrl || '/avatars/default-avatar.svg';
  }
  if (input.country !== undefined) {
    patch.country = input.country || null;
  }

  const supabase = createServiceRoleSupabaseClient(context);
  const { data, error } = await supabase
    .from('profiles')
    .update(patch)
    .eq('id', userId)
    .select('id, email, full_name, avatar_url, country, plan_tier, updated_at')
    .maybeSingle();

  if (error) {
    throw new ApiError(`Failed to update user profile: ${error.message}`, { status: 500, code: 'db_error' });
  }

  if (!data) {
    throw new ApiError('Profile record not found.', { status: 404, code: 'not_found' });
  }

  return {
    configured: true,
    profile: mapRow(data as Record<string, unknown>),
  };
}
