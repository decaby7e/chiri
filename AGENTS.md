# Working on Chiri custom builds

## Start and scope

- Read `~/.ai/AGENTS.md`, `~/.ai/INDEX.md`, then the matching `~/.ai/projects/chiri-build/MEMORY.md` when available. Treat deployment and test history as dated evidence, not current state.
- Read [README](README.md), [build prerequisites/workflows](docs/BUILDING_FROM_SOURCE.md), and relevant feature docs before changes. This is the React/TypeScript + Tauri/Rust CalDAV client; preserve the **`1.0.0-custom`** label consistently across package/Tauri/Cargo versions unless explicitly asked otherwise.
- Check Git status and preserve dirty/untracked work. Concurrent coding should use separate Git worktrees of this repository, with agreed file ownership. A new worktree does **not** copy uncommitted edits, untracked files or ignored dependencies; arrange any deliberate safe transfer rather than assuming the current candidate is present.

## Verification (repository root)

Commands are verified against `package.json`, `vitest.config.ts` and
`.github/workflows/checks.yml`; they are not claims of execution. Use an already
prepared toolchain/dependencies. CI wraps commands with `nix develop -c`; entering
Nix or invoking package managers can fetch/setup dependencies and is not inherently
offline.

| Purpose | Command | Limit |
| --- | --- | --- |
| Default unit/component tests | `pnpm test` | Node + jsdom projects only; excludes live CalDAV integration. No real desktop/WebView/drag-performance acceptance. |
| Frontend lint | `pnpm lint` | Biome lint only; CI's lint + format gate is `pnpm exec biome check .` (no writes). |
| Frontend build/type gate | `pnpm build` | Runs `tsc && vite build`; writes `dist/`, not a native application build. |
| Rust formatting | `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | Report-only; do not broadly rewrite unrelated files. |
| Rust unit tests | `cargo test --manifest-path src-tauri/Cargo.toml --all-targets` | Requires native Tauri/system libraries and cached crates; not live-app validation. |
| Rust lint | `pnpm lint:rust` | Clippy, all targets, warnings denied; may compile dependencies. |

For strict offline Rust tests add `--locked --offline`; use equivalent Cargo
flags/environment for other Rust gates rather than permitting downloads or
lockfile rewrites. If pnpm reports `ERR_PNPM_VERIFY_DEPS_BEFORE_RUN`, report the
metadata mismatch: do not install, upgrade pnpm, weaken `verifyDepsBeforeRun`, or
regenerate lockfiles incidentally. Any use of already installed binaries as a
fallback must preserve the script's arguments and be reported explicitly.

## Live checks and generated output

- `pnpm test:integration` is a separate real-CalDAV project when `CHIRI_TEST_CALDAV_*` is configured. `pnpm test:integration:all` (`scripts/test-integration-all.sh`) starts/stops local Nix servers and temporarily rewrites `.env.local`; it is not a default offline unit-test step. Use only approved disposable test accounts/servers, never real task/account data.
- Native `pnpm run build:app` is separate artifact-producing Tauri packaging; it requires prepared platform prerequisites. See the build doc rather than installing dependencies or building/launching the app incidentally.
- Keep `dist/`, `src-tauri/target/`, `coverage/` and `src-tauri/gen/schemas/` changes out of unrelated patches; preserve existing generated/untracked files instead of deleting them. Avoid `pnpm format`/`pnpm fix` (broad writes) as validation.
- Do not read credential/account stores, touch real task databases, change renderer/user settings, start sync, replace `/usr/bin/Chiri`, restart the installed application, publish or deploy as a coding smoke test. A local source change/build does not authorize production operations.
