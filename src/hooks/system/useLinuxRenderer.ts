import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isLinuxPlatform } from '$utils/platform';

export interface LinuxRendererPreferences {
  compatibilityMode: boolean;
  appliedCompatibilityMode: boolean;
}

// Kept native and machine-local: WebView localStorage cannot be read before
// WebKit starts, and a driver workaround should not be imported across machines.
export const useLinuxRenderer = () => {
  const isLinux = isLinuxPlatform();
  const [preferences, setPreferences] = useState<LinuxRendererPreferences | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(false);
  const pendingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    if (isLinux) {
      invoke<LinuxRendererPreferences>('get_linux_renderer_preferences').then(
        (value) => {
          if (active) setPreferences(value);
        },
        () => {
          if (active) setError('Could not read renderer preferences.');
        },
      );
    }
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, [isLinux]);

  const setCompatibilityMode = useCallback(
    async (compatibilityMode: boolean) => {
      if (!isLinux || !preferences || pendingRef.current) return;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      try {
        const value = await invoke<LinuxRendererPreferences>('set_linux_renderer_preferences', {
          compatibilityMode,
        });
        if (mountedRef.current) setPreferences(value);
      } catch {
        if (mountedRef.current) setError('Could not save renderer preferences.');
      } finally {
        pendingRef.current = false;
        if (mountedRef.current) setPending(false);
      }
    },
    [isLinux, preferences],
  );

  return {
    compatibilityMode: preferences?.compatibilityMode ?? null,
    pending,
    error,
    restartRequired:
      preferences !== null &&
      preferences.compatibilityMode !== preferences.appliedCompatibilityMode,
    setCompatibilityMode,
  };
};
