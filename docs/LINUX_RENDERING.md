# Linux renderer settings

In **Settings → Startup & Window**, **Renderer compatibility mode** controls WebKitGTK's DMA-BUF renderer:

- **On:** disables DMA-BUF rendering, retaining Chiri's existing graphics-driver workaround. This can prevent startup crashes with some NVIDIA/Wayland configurations.
- **Off:** enables WebKit's normal DMA-BUF rendering path. This can improve scrolling on supported drivers.

Changing the setting does not affect the running renderer. Use the **Restart now** prompt, or fully quit and reopen Chiri, to apply it. Restart is never automatic, and the restart button is disabled while the preference is being saved.

## Persistence and environment variables

This is a machine-local preference stored in:

```text
${XDG_CONFIG_HOME:-~/.config}/garden.chiri.Chiri/renderer-settings.json
```

It is stored separately from portable/imported settings because it depends on the local graphics driver and must be read before WebKit starts. Chiri writes the file atomically with owner-only permissions.

A saved choice takes precedence over `WEBKIT_DISABLE_DMABUF_RENDERER`. This matters because a relaunch inherits the old process's renderer environment. Without a saved choice, Chiri honors `WEBKIT_DISABLE_DMABUF_RENDERER=0`; otherwise compatibility mode remains enabled by default. Missing or invalid settings fall back to this startup policy.

## Recovery if enabling DMA-BUF prevents startup

With Chiri fully closed, edit **only** `renderer-settings.json` to contain:

```json
{
  "compatibilityMode": true
}
```

Then reopen Chiri. Do not delete the configuration directory or task database. Alternatively, remove only this renderer preference file and launch with `WEBKIT_DISABLE_DMABUF_RENDERER=1` to restore the conservative startup default.
