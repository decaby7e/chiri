import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemSettings } from '$components/settings/SystemSettings';

const mocks = vi.hoisted(() => ({
  platform: 'linux',
  invoke: vi.fn(),
  relaunch: vi.fn(),
  setConfirmBeforeQuitAppliedValue: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: mocks.relaunch }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('$lib/shutdown', () => ({ flushLocalState: vi.fn(async () => {}) }));
vi.mock('$hooks/system/useAutostart', () => ({
  useAutostart: () => ({ enabled: false, pending: false, error: null, setEnabled: vi.fn() }),
}));
vi.mock('$hooks/system/useTrayHostAvailability', () => ({
  useTrayHostAvailability: () => ({ isAvailable: true }),
}));
vi.mock('$utils/platform', () => ({
  isLinuxPlatform: () => mocks.platform === 'linux',
  isMacPlatform: () => mocks.platform === 'macos',
  isAppImageInstall: async () => false,
  isAppImageDesktopFileInstalled: async () => false,
  installAppImageDesktopIntegration: vi.fn(),
  removeAppImageDesktopIntegration: vi.fn(),
}));
vi.mock('$context/settingsContext', () => ({
  useSettingsStore: () => ({
    enableSystemTray: true,
    setEnableSystemTray: vi.fn(),
    enableSystemTrayExplicitlySet: true,
    setEnableSystemTrayExplicitlySet: vi.fn(),
    showWindowOnLoginLaunch: false,
    setShowWindowOnLoginLaunch: vi.fn(),
    hideDockIconWhenWindowClosed: true,
    setHideDockIconWhenWindowClosed: vi.fn(),
    confirmBeforeQuit: true,
    setConfirmBeforeQuit: vi.fn(),
    confirmBeforeQuitAppliedValue: true,
    setConfirmBeforeQuitAppliedValue: mocks.setConfirmBeforeQuitAppliedValue,
    windowDecorationStyle: 'integrated',
    setWindowDecorationStyle: vi.fn(),
  }),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

describe('SystemSettings renderer preference', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.platform = 'linux';
    mocks.invoke.mockReset();
    mocks.relaunch.mockReset().mockResolvedValue(undefined);
    mocks.setConfirmBeforeQuitAppliedValue.mockReset();
    mocks.invoke.mockImplementation((command, args) => {
      if (command === 'get_linux_renderer_preferences') {
        return Promise.resolve({ compatibilityMode: true, appliedCompatibilityMode: true });
      }
      if (command === 'set_linux_renderer_preferences') {
        return Promise.resolve({
          compatibilityMode: args.compatibilityMode,
          appliedCompatibilityMode: true,
        });
      }
      return Promise.resolve();
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const render = async () => {
    await act(async () => root.render(<SystemSettings />));
  };
  const checkbox = () =>
    container.querySelector<HTMLInputElement>('#linux-renderer-compatibility-mode')!;
  const restartButton = () =>
    Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Restart now'),
    );

  it('loads the native startup choice under Startup & window with driver guidance', async () => {
    await render();
    expect(container.textContent).toContain('Startup & window');
    expect(container.textContent).toContain('NVIDIA with Wayland');
    expect(container.textContent).toContain('Turn off if scrolling is slow. Requires restart.');
    expect(checkbox().checked).toBe(true);
    expect(checkbox().disabled).toBe(false);
    expect(restartButton()).toBeUndefined();
    expect(mocks.invoke).toHaveBeenCalledWith('get_linux_renderer_preferences');
  });

  it('reflects an already-applied fast renderer without asking for restart', async () => {
    mocks.invoke.mockResolvedValue({ compatibilityMode: false, appliedCompatibilityMode: false });
    await render();
    expect(checkbox().checked).toBe(false);
    expect(restartButton()).toBeUndefined();
  });

  it('saves a change but restarts only when the user explicitly chooses Restart now', async () => {
    await render();
    await act(async () => checkbox().click());
    expect(mocks.invoke).toHaveBeenCalledWith('set_linux_renderer_preferences', {
      compatibilityMode: false,
    });
    expect(checkbox().checked).toBe(false);
    expect(container.textContent).toContain('Restart to apply renderer compatibility mode changes');
    expect(mocks.relaunch).not.toHaveBeenCalled();
    await act(async () => restartButton()!.click());
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });

  it('clears restart requirement when the choice returns to its applied value', async () => {
    await render();
    await act(async () => checkbox().click());
    expect(restartButton()).toBeDefined();
    await act(async () => checkbox().click());
    expect(checkbox().checked).toBe(true);
    expect(restartButton()).toBeUndefined();
  });

  it('keeps previous choice and displays an error when saving fails', async () => {
    await render();
    mocks.invoke.mockRejectedValueOnce(new Error('test save failure'));
    await act(async () => checkbox().click());
    expect(checkbox().checked).toBe(true);
    expect(checkbox().disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not save renderer preferences.',
    );
    expect(restartButton()).toBeUndefined();
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  it('disables the setting while loading and reports failed native reads', async () => {
    const request = deferred<unknown>();
    mocks.invoke.mockReturnValue(request.promise);
    await render();
    expect(checkbox().disabled).toBe(true);
    await act(async () => request.reject(new Error('test read failure')));
    expect(checkbox().disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not read renderer preferences.',
    );
  });

  it('serializes rapid changes and disables controls until the file is saved', async () => {
    await render();
    const request = deferred<unknown>();
    mocks.invoke.mockReturnValueOnce(request.promise);
    await act(async () => {
      checkbox().click();
      checkbox().click();
    });
    expect(checkbox().disabled).toBe(true);
    expect(
      mocks.invoke.mock.calls.filter(([command]) => command === 'set_linux_renderer_preferences'),
    ).toHaveLength(1);
    expect(container.textContent).toContain('Saving renderer preference...');
    await act(async () =>
      request.resolve({ compatibilityMode: false, appliedCompatibilityMode: true }),
    );
    expect(checkbox().disabled).toBe(false);
    expect(checkbox().checked).toBe(false);
  });

  it('prevents restart while a further preference change is still saving', async () => {
    await render();
    await act(async () => checkbox().click());
    const request = deferred<unknown>();
    mocks.invoke.mockReturnValueOnce(request.promise);
    await act(async () => checkbox().click());
    expect(restartButton()!.disabled).toBe(true);
    await act(async () => restartButton()!.click());
    expect(mocks.relaunch).not.toHaveBeenCalled();
    await act(async () =>
      request.resolve({ compatibilityMode: true, appliedCompatibilityMode: true }),
    );
    expect(restartButton()).toBeUndefined();
  });

  it('does not claim the new renderer is applied if relaunch fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await render();
    await act(async () => checkbox().click());
    mocks.relaunch.mockRejectedValueOnce(new Error('test relaunch failure'));
    await act(async () => restartButton()!.click());
    expect(restartButton()).toBeDefined();
    expect(checkbox().checked).toBe(false);
  });

  it.each(['macos', 'windows'])(
    'does not show or invoke Linux renderer settings on %s',
    async (platform) => {
      mocks.platform = platform;
      await render();
      expect(checkbox()).toBeNull();
      expect(mocks.invoke).not.toHaveBeenCalled();
    },
  );
});
