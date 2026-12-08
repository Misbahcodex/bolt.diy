import { atom } from 'nanostores';

export const DEFAULT_AVATARS = [
  { id: 'default', name: 'Default', src: '/avatars/default-avatar.svg' },
  { id: 'female', name: 'Female', src: '/avatars/female-avatar.svg' },
  { id: 'male', name: 'Male', src: '/avatars/male-avatar.svg' },
] as const;

export const DEFAULT_AVATAR = DEFAULT_AVATARS[0].src;

export interface Profile {
  username: string;
  bio: string;
  avatar: string;
  country?: string;
  planTier?: 'free' | 'pro' | 'enterprise';
  syncedFromServer?: boolean;
}

const storedProfile = typeof window !== 'undefined' ? localStorage.getItem('bolt_profile') : null;

function loadProfile(): Profile {
  if (storedProfile) {
    try {
      const parsed = JSON.parse(storedProfile) as Partial<Profile>;

      return {
        username: parsed.username ?? '',
        bio: parsed.bio ?? '',
        avatar: parsed.avatar?.trim() || DEFAULT_AVATAR,
        country: parsed.country,
        planTier: parsed.planTier,
      };
    } catch (error) {
      console.error('Failed to load saved profile:', error);
    }
  }

  return { username: '', bio: '', avatar: DEFAULT_AVATAR };
}

export const profileStore = atom<Profile>(loadProfile());

export const updateProfile = (updates: Partial<Profile>) => {
  profileStore.set({ ...profileStore.get(), ...updates });

  if (typeof window !== 'undefined') {
    localStorage.setItem('bolt_profile', JSON.stringify(profileStore.get()));
  }
};

export async function fetchProfileFromServer(): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return;
  }

  try {
    const response = await fetch('/api/profile', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      return;
    }

    const data = (await response.json()) as {
      configured?: boolean;
      profile?: {
        fullName?: string | null;
        avatarUrl?: string | null;
        country?: string | null;
        planTier?: 'free' | 'pro' | 'enterprise';
      } | null;
    };

    if (data.configured && data.profile) {
      updateProfile({
        username: data.profile.fullName ?? profileStore.get().username,
        avatar: data.profile.avatarUrl?.trim() || DEFAULT_AVATAR,
        country: data.profile.country ?? undefined,
        planTier: data.profile.planTier ?? 'free',
        syncedFromServer: true,
      });
    }
  } catch {
    // Keep local cache fallback intact if offline or unconfigured
  }
}

export async function saveProfileToServer(updates: {
  fullName?: string;
  avatarUrl?: string;
  country?: string;
}): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return false;
  }

  try {
    const response = await fetch('/api/profile', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });

    return response.ok;
  } catch {
    return false;
  }
}
