import { atom } from 'nanostores';
import { toast } from 'react-toastify';
import { logStore } from './logs';
import type { NetlifyConnectionState } from '~/types/netlify';

// Initialize with stored connection
const storedConnection = typeof window !== 'undefined' ? localStorage.getItem('netlify_connection') : null;

const initialConnection: NetlifyConnectionState = storedConnection
  ? JSON.parse(storedConnection)
  : {
      user: null,
      token: '',
      stats: undefined,
    };

export const netlifyConnection = atom<NetlifyConnectionState>(initialConnection);
export const isConnecting = atom<boolean>(false);
export const isFetchingStats = atom<boolean>(false);

export async function initializeNetlifyConnection() {
  // User-supplied connector tokens are loaded from local storage only (no client env tokens).
}

export const updateNetlifyConnection = (updates: Partial<NetlifyConnectionState>) => {
  const currentState = netlifyConnection.get();
  const newState = { ...currentState, ...updates };
  netlifyConnection.set(newState);

  // Persist to localStorage
  if (typeof window !== 'undefined') {
    localStorage.setItem('netlify_connection', JSON.stringify(newState));
  }
};

export async function fetchNetlifyStats(token: string) {
  try {
    isFetchingStats.set(true);

    const sitesResponse = await fetch('https://api.netlify.com/api/v1/sites', {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!sitesResponse.ok) {
      throw new Error(`Failed to fetch sites: ${sitesResponse.status}`);
    }

    const sites = (await sitesResponse.json()) as any;

    const currentState = netlifyConnection.get();
    updateNetlifyConnection({
      ...currentState,
      stats: {
        sites,
        totalSites: sites.length,
        lastUpdated: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error('Netlify API Error:', error);
    logStore.logError('Failed to fetch Netlify stats', { error });
    toast.error('Failed to fetch Netlify statistics');
  } finally {
    isFetchingStats.set(false);
  }
}

// Export alias for consistency with other stores
export const fetchNetlifyStatsViaAPI = fetchNetlifyStats;
