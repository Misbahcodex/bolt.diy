import Cookies from 'js-cookie';
import { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { BRANDING } from '~/config/branding';
import { isManagedAiUiEnabled } from '~/lib/ai/managed-mode';
import { API_KEYS_UPDATED_EVENT, type ApiKeysUpdatedDetail } from '~/lib/api/apiKeys';
import { setSecureCookie } from '~/lib/api/secure-cookies';
import { getAll, openDatabase } from '~/lib/persistence/db';
import type { MCPConfig } from '~/lib/services/mcpService';
import { useMCPStore } from '~/lib/stores/mcp';
import { DEFAULT_AVATARS, DEFAULT_AVATAR, updateProfile } from '~/lib/stores/profile';
import { providersStore, updateProviderSettings } from '~/lib/stores/settings';
import { setTheme, themeStore } from '~/lib/stores/theme';
import { THEMES, type Theme } from '~/types/theme';
import { PROVIDER_LIST } from '~/utils/constants';

const COMPLETED_KEY = 'bolt_onboarding_completed';
const EMPTY_MCP_CONFIG = { mcpServers: {} };

export function FirstRunOnboarding() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState<string>(DEFAULT_AVATAR);
  const [providerName, setProviderName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [mcpText, setMcpText] = useState(JSON.stringify(EMPTY_MCP_CONFIG, null, 2));
  const [selectedTheme, setSelectedTheme] = useState<Theme>(() => themeStore.get());

  const [interfaceOptions, setInterfaceOptions] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('bolt_interface_options') || '{}');
      return {
        accentIntensity: typeof saved.accentIntensity === 'number' ? saved.accentIntensity : 50,
        cornerRadius: ['sharp', 'soft', 'round'].includes(saved.cornerRadius) ? saved.cornerRadius : 'soft',
        compactMode: Boolean(saved.compactMode),
        animatedTransitions: saved.animatedTransitions !== false,
      };
    } catch {
      return { accentIntensity: 50, cornerRadius: 'soft', compactMode: false, animatedTransitions: true };
    }
  });

  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const managedAiUi = isManagedAiUiEnabled();
  const initializeMcp = useMCPStore((store) => store.initialize);
  const updateMcpSettings = useMCPStore((store) => store.updateSettings);
  const mcpInitialized = useMCPStore((store) => store.isInitialized);

  const stepTitles = useMemo(
    () =>
      managedAiUi
        ? // Managed mode: omit MCP setup step until per-request connector architecture is implemented.
          ['Your profile', 'Appearance']
        : ['Your profile', 'Connect an AI provider', 'MCP servers', 'Appearance'],
    [managedAiUi],
  );
  const currentStepKey = managedAiUi
    ? (['profile', 'appearance'][step] ?? 'profile')
    : (['profile', 'provider', 'mcp', 'appearance'][step] ?? 'profile');

  const lastStepIndex = stepTitles.length - 1;

  useEffect(() => {
    let active = true;

    const checkFirstRun = async () => {
      // Smoke tests can bypass the first-run modal without changing saved setup state.
      const searchParams = new URLSearchParams(window.location.search);

      if (searchParams.get('skipOnboarding') === 'true' || searchParams.get('smokeTest') === 'true') {
        return;
      }

      if (localStorage.getItem(COMPLETED_KEY)) {
        return;
      }

      try {
        const storedProfile = localStorage.getItem('bolt_profile');
        const profile = storedProfile ? (JSON.parse(storedProfile) as { username?: string }) : undefined;

        const hasExistingSetup = Boolean(
          profile?.username ||
          localStorage.getItem('bolt_theme') ||
          localStorage.getItem('provider_settings') ||
          localStorage.getItem('bolt_user_profile') ||
          Cookies.get('apiKeys'),
        );

        const db = await openDatabase();
        const existingChats = db ? await getAll(db) : [];
        db?.close();

        if (!active) {
          return;
        }

        if (hasExistingSetup || existingChats.length > 0) {
          localStorage.setItem(COMPLETED_KEY, 'true');
          return;
        }

        setOpen(true);
      } catch (err) {
        console.error('Could not check first-run setup state:', err);

        if (active) {
          setOpen(true);
        }
      }
    };
    void checkFirstRun();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (open && !mcpInitialized) {
      void initializeMcp();
    }
  }, [open, mcpInitialized, initializeMcp]);

  const finish = () => {
    localStorage.setItem(COMPLETED_KEY, 'true');
    setOpen(false);
  };

  const saveApiKey = () => {
    const current = Cookies.get('apiKeys');

    let keys: Record<string, string> = {};

    try {
      keys = current ? (JSON.parse(current) as Record<string, string>) : {};
    } catch {
      keys = {};
    }

    if (providerName && apiKey.trim()) {
      const apiKeys = { ...keys, [providerName]: apiKey.trim() };
      setSecureCookie('apiKeys', JSON.stringify(apiKeys), { expires: 365 });
      window.dispatchEvent(
        new CustomEvent<ApiKeysUpdatedDetail>(API_KEYS_UPDATED_EVENT, { detail: { apiKeys, providerName } }),
      );
    }

    /*
     * Onboarding is an explicit provider selection step. Start with every
     * provider disabled and enable only the selected provider when a key was
     * supplied. Users can enable additional providers later in Settings.
     */
    const currentProviders = providersStore.get();
    Object.keys(currentProviders).forEach((name) => {
      updateProviderSettings(name, { enabled: name === providerName && Boolean(apiKey.trim()) });
    });

    const providerSettings = providersStore.get();
    Cookies.set(
      'providers',
      JSON.stringify(
        Object.fromEntries(Object.entries(providerSettings).map(([name, provider]) => [name, provider.settings])),
      ),
    );
  };

  const next = async () => {
    setError('');

    if (currentStepKey === 'profile' && name.trim()) {
      updateProfile({ username: name.trim(), avatar });
    } else if (currentStepKey === 'profile') {
      updateProfile({ avatar });
    }

    if (currentStepKey === 'provider') {
      saveApiKey();
    }

    if (currentStepKey === 'mcp') {
      try {
        const config = JSON.parse(mcpText) as MCPConfig;

        if (!config || typeof config.mcpServers !== 'object' || config.mcpServers === null) {
          throw new Error('Configuration must include an mcpServers object.');
        }

        setSaving(true);

        const currentSettings = useMCPStore.getState().settings;
        await updateMcpSettings({ ...currentSettings, mcpConfig: config });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save MCP configuration.');
        setSaving(false);

        return;
      }
      setSaving(false);
    }

    if (currentStepKey === 'appearance') {
      setTheme(selectedTheme);
      localStorage.setItem('bolt_interface_options', JSON.stringify(interfaceOptions));

      const root = document.documentElement;
      root.dataset.accentIntensity = String(interfaceOptions.accentIntensity);
      root.style.setProperty('--interface-accent-strength', `${interfaceOptions.accentIntensity}%`);
      root.dataset.cornerRadius = interfaceOptions.cornerRadius;
      root.dataset.compactMode = String(interfaceOptions.compactMode);
      root.dataset.animatedTransitions = String(interfaceOptions.animatedTransitions);
    }

    if (step >= lastStepIndex) {
      finish();
    } else {
      setStep((current) => current + 1);
    }
  };

  if (!open) {
    return null;
  }

  return (
    <DialogRoot
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setOpen(true);
        }
      }}
    >
      <Dialog
        backdropClassName="!bg-black/60 !backdrop-blur-md"
        className="w-[min(560px,calc(100vw-2rem))] max-h-[90vh] overflow-y-auto !rounded-[var(--orix-radius-dialog)] !border-[var(--orix-border)] !bg-[var(--orix-panel)] p-6 !text-[var(--orix-text)]"
        showCloseButton={false}
      >
        <div className="mb-5">
          <div className="mb-2 text-xs font-medium text-[var(--orix-text-muted)]">
            Step {step + 1} of {stepTitles.length}
          </div>
          <div className="mb-3 flex gap-1" aria-hidden="true">
            {stepTitles.map((title, index) => (
              <span
                key={title}
                className={`h-1 flex-1 rounded-full ${index <= step ? 'bg-[var(--orix-accent)]' : 'bg-[var(--orix-border)]'}`}
              />
            ))}
          </div>
          <DialogTitle className="text-xl font-semibold">Welcome to {BRANDING.name}</DialogTitle>
          <DialogDescription className="mt-1 text-sm !text-[var(--orix-text-muted)]">
            Let’s get your workspace ready. Optional details can be left blank and changed later in Settings.
          </DialogDescription>
        </div>

        {step === 0 && (
          <div className="space-y-3">
            <label className="block text-sm font-medium" htmlFor="onboarding-name">
              What should we call you?
            </label>
            <input
              id="onboarding-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Your name"
              className="w-full rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-bg)] px-3 py-2 text-sm text-[var(--orix-text)] outline-none focus:border-[var(--orix-accent)]"
            />
            <div>
              <span className="mb-2 block text-sm font-medium">Choose an avatar</span>
              <div className="flex flex-wrap items-center gap-3">
                {DEFAULT_AVATARS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    aria-label={`Use ${preset.name} avatar`}
                    aria-pressed={avatar === preset.src}
                    onClick={() => setAvatar(preset.src)}
                    className={`h-14 w-14 overflow-hidden rounded-full border-2 ${avatar === preset.src ? 'border-[var(--orix-accent)] ring-2 ring-[var(--orix-accent)]/40' : 'border-[var(--orix-border)]'}`}
                  >
                    <img src={preset.src} alt="" className="h-full w-full object-cover" />
                  </button>
                ))}
                <label className="flex h-14 cursor-pointer items-center rounded-[var(--orix-radius-control)] border border-dashed border-[var(--orix-border)] px-3 text-xs text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)]">
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0];

                      if (!file) {
                        return;
                      }

                      if (!file.type.startsWith('image/')) {
                        setError('Choose an image file.');
                        return;
                      }

                      if (file.size > 2 * 1024 * 1024) {
                        setError('Choose an image smaller than 2 MB.');
                        return;
                      }

                      const reader = new FileReader();

                      reader.onload = () => {
                        if (typeof reader.result === 'string') {
                          setAvatar(reader.result);
                          setError('');
                        } else {
                          setError('Could not read that image.');
                        }
                      };
                      reader.onerror = () => setError('Could not read that image.');
                      reader.readAsDataURL(file);
                      event.target.value = '';
                    }}
                  />
                  Upload image
                </label>
                {avatar.startsWith('data:image/') && (
                  <img
                    src={avatar}
                    alt="Uploaded avatar preview"
                    className="h-14 w-14 rounded-full border border-[var(--orix-border)] object-cover"
                  />
                )}
              </div>
              {error && (
                <p role="alert" className="mt-2 text-xs text-[var(--orix-error)]">
                  {error}
                </p>
              )}
            </div>
          </div>
        )}

        {currentStepKey === 'provider' && (
          <div className="space-y-3">
            <p className="text-sm text-[var(--orix-text-muted)]">
              Choose a provider and add its API key to start building. You can skip this and enable providers later in
              Settings, then add their keys from the prompt box.
            </p>
            <label className="block text-sm font-medium" htmlFor="onboarding-provider">
              AI provider
            </label>
            <select
              id="onboarding-provider"
              value={providerName}
              onChange={(event) => setProviderName(event.target.value)}
              className="w-full rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-bg)] px-3 py-2 text-sm text-[var(--orix-text)]"
            >
              <option value="">None for now</option>
              {PROVIDER_LIST.map((provider) => (
                <option key={provider.name} value={provider.name}>
                  {provider.name}
                </option>
              ))}
            </select>
            <label className="block text-sm font-medium" htmlFor="onboarding-api-key">
              API key
            </label>
            <input
              id="onboarding-api-key"
              type="password"
              autoComplete="new-password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="Paste your API key"
              className="w-full rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-bg)] px-3 py-2 text-sm text-[var(--orix-text)] outline-none focus:border-[var(--orix-accent)]"
            />
          </div>
        )}

        {currentStepKey === 'mcp' && (
          <div className="space-y-3">
            <p className="text-sm text-[var(--orix-text-muted)]">
              Add MCP server configuration as JSON. You can leave this empty and set it up later in Settings.
            </p>
            <label className="block text-sm font-medium" htmlFor="onboarding-mcp">
              MCP configuration
            </label>
            <textarea
              id="onboarding-mcp"
              spellCheck={false}
              value={mcpText}
              onChange={(event) => setMcpText(event.target.value)}
              rows={9}
              className="w-full resize-y rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-bg)] px-3 py-2 font-mono text-xs text-[var(--orix-text)] outline-none focus:border-[var(--orix-accent)]"
            />
            {error && (
              <p role="alert" className="text-sm text-[var(--orix-error)]">
                {error}
              </p>
            )}
          </div>
        )}

        {currentStepKey === 'appearance' && (
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-sm font-medium" htmlFor="onboarding-theme">
                Color theme
              </label>
              <select
                id="onboarding-theme"
                value={selectedTheme}
                onChange={(event) => setSelectedTheme(event.target.value as Theme)}
                className="w-full rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-bg)] px-3 py-2 text-sm text-[var(--orix-text)]"
              >
                {(['light', 'dark'] as const).map((mode) => (
                  <optgroup key={mode} label={`${mode[0].toUpperCase()}${mode.slice(1)} themes`}>
                    {THEMES.filter((theme) => theme.mode === mode).map((theme) => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <div className="rounded-[var(--orix-radius-control)] bg-[var(--orix-raised)] p-3">
              <label className="flex items-center justify-between gap-3 text-sm">
                <span>
                  Accent intensity{' '}
                  <span className="text-[var(--orix-text-muted)]">({interfaceOptions.accentIntensity}%)</span>
                </span>
                <input
                  aria-label="Accent intensity"
                  type="range"
                  min="0"
                  max="100"
                  value={interfaceOptions.accentIntensity}
                  onChange={(event) =>
                    setInterfaceOptions({ ...interfaceOptions, accentIntensity: Number(event.target.value) })
                  }
                  className="w-1/2 accent-[var(--orix-accent)]"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-[var(--orix-radius-control)] bg-[var(--orix-raised)] p-3">
              <span className="text-sm">Corner radius</span>
              <div className="flex gap-1" role="group" aria-label="Corner radius">
                {(['sharp', 'soft', 'round'] as const).map((radius) => (
                  <button
                    key={radius}
                    type="button"
                    aria-pressed={interfaceOptions.cornerRadius === radius}
                    onClick={() => setInterfaceOptions({ ...interfaceOptions, cornerRadius: radius })}
                    className={`appearance-none rounded-[var(--orix-radius-control)] px-2 py-1 text-xs capitalize ${interfaceOptions.cornerRadius === radius ? 'bg-[var(--orix-accent)] text-[var(--orix-on-accent)]' : 'bg-[var(--orix-panel)] text-[var(--orix-text-muted)]'}`}
                  >
                    {radius}
                  </button>
                ))}
              </div>
            </div>

            {(
              [
                ['compactMode', 'Compact mode', 'Tighter spacing in lists'],
                ['animatedTransitions', 'Animated transitions', 'Smooth theme switching'],
              ] as const
            ).map(([key, label, description]) => (
              <label
                key={key}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-[var(--orix-radius-control)] bg-[var(--orix-raised)] p-3"
              >
                <span>
                  <span className="block text-sm">{label}</span>
                  <span className="text-xs text-[var(--orix-text-muted)]">{description}</span>
                </span>
                <input
                  type="checkbox"
                  checked={interfaceOptions[key]}
                  onChange={(event) => setInterfaceOptions({ ...interfaceOptions, [key]: event.target.checked })}
                  className="h-4 w-4 accent-[var(--orix-accent)]"
                />
              </label>
            ))}
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-3">
          <div className="flex gap-2">
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep((current) => current - 1)}
                className="appearance-none rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] px-4 py-2 text-sm text-[var(--orix-text)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]"
              >
                Back
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void next()}
              className="rounded-[var(--orix-radius-control)] bg-[var(--orix-accent)] px-4 py-2 text-sm font-medium text-[var(--orix-on-accent)] hover:opacity-90 disabled:opacity-60"
            >
              {saving ? 'Saving…' : step >= lastStepIndex ? 'Finish setup' : 'Continue'}
            </button>
          </div>
        </div>
      </Dialog>
    </DialogRoot>
  );
}
