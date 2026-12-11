import { LoadingSpinner } from '$components/LoadingSpinner';
import type { useLinuxRenderer } from '$hooks/system/useLinuxRenderer';

interface LinuxRendererSettingsProps {
  renderer: ReturnType<typeof useLinuxRenderer>;
}

export const LinuxRendererSettings = ({ renderer }: LinuxRendererSettingsProps) => (
  <div className="overflow-hidden rounded-lg border border-surface-300 bg-white dark:border-surface-700 dark:bg-surface-800">
    <label
      htmlFor="linux-renderer-compatibility-mode"
      className="flex items-center justify-between gap-4 p-4"
    >
      <div>
        <p className="text-sm text-surface-700 dark:text-surface-300">
          Renderer compatibility mode
        </p>
        <p className="text-surface-500 text-xs dark:text-surface-400">
          Disables DMA-BUF rendering to avoid graphics-driver crashes, especially on NVIDIA with
          Wayland. Turn off if scrolling is slow. Requires restart.
        </p>
        {renderer.pending && (
          <p className="flex items-center gap-1.5 text-surface-500 text-xs dark:text-surface-400">
            <LoadingSpinner className="size-3" /> Saving renderer preference...
          </p>
        )}
      </div>
      <input
        id="linux-renderer-compatibility-mode"
        type="checkbox"
        checked={renderer.compatibilityMode ?? true}
        disabled={renderer.compatibilityMode === null || renderer.pending}
        onChange={(event) => void renderer.setCompatibilityMode(event.target.checked)}
        className="shrink-0 rounded-sm border-surface-300 outline-hidden focus:ring-2 focus:ring-primary-ink focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
      />
    </label>
    {renderer.error && (
      <p role="alert" className="px-4 pb-4 text-semantic-error text-xs">
        {renderer.error}
      </p>
    )}
  </div>
);
