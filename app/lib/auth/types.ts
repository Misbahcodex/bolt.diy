import type { User } from '@supabase/supabase-js';

/**
 * Minimal, non-sensitive user representation safe to serialize across server
 * loaders and browser components. Never includes tokens or internal metadata.
 */
export interface PublicAuthUser {
  id: string;
  email: string | null;
  fullName: string | null;
  avatarUrl: string | null;
  emailConfirmedAt: string | null;
}

/**
 * Converts a Supabase-verified `User` object into a safe public representation.
 */
export function toPublicAuthUser(user: User | null | undefined): PublicAuthUser | null {
  if (!user) {
    return null;
  }

  const metadata = (user.user_metadata ?? {}) as Record<string, unknown>;
  const fullName =
    typeof metadata.full_name === 'string' && metadata.full_name.trim()
      ? metadata.full_name.trim()
      : typeof metadata.name === 'string' && metadata.name.trim()
        ? metadata.name.trim()
        : null;
  const avatarUrl =
    typeof metadata.avatar_url === 'string' && metadata.avatar_url.trim() ? metadata.avatar_url.trim() : null;

  return {
    id: user.id,
    email: user.email ?? null,
    fullName,
    avatarUrl,
    emailConfirmedAt: user.email_confirmed_at ?? null,
  };
}
