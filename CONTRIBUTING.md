# Contributing to WebScoop

How to build, test and release WebScoop. For using the app, see the [README](README.md).

## Requirements

- **Node.js 26 LTS** or newer (`node -v` to check)
- npm (bundled with Node.js)
- Google Chrome, Chromium, or Microsoft Edge — required only for the optional JavaScript rendering feature. On Windows/macOS it is auto-detected; on exotic setups you can point WebScoop to the executable in **Settings → Chromium / JS Rendering**.

> Native module note: `better-sqlite3` is compiled against Electron automatically during `npm install` (via `electron-builder install-app-deps`). No manual steps are needed.

## Development

```bash
# Install dependencies
npm install

# Run in development mode (with hot reload)
npm run dev

# Quality checks
npm run typecheck   # tsc + vue-tsc
npm run lint        # eslint (flat config)
npm test            # vitest run — unit tests
npm run test:watch  # vitest in watch mode

# Build production bundles into out/ (does NOT create an installer)
npm run build

# Preview the production build
# NOTE: preview serves the existing out/ folder — run `npm run build` first
# if you changed code, otherwise you will see a stale version.
npm run preview
```

## Testing

Unit tests for the engine live in `src/core/__tests__/`, those for the interface next to the code in `src/renderer/src/`. They run with [Vitest](https://vitest.dev):

| File | Covers |
| --- | --- |
| `queue.test.ts` | URL dedup, fragment stripping, trailing-slash / `index.html` canonicalization, query-order canonicalization, priority ordering |
| `crawler-warc.test.ts` | Optional WARC export during a crawl: original (pre-rewrite) responses, decoded headers, streamed large files, directory index replay aliases, incremental append, fresh-crawl overwrite, failure isolation |
| `crawler-resume.test.ts` | Local links across runs: cancel and resume, incremental updates, retried files |
| `crawler-limits.test.ts` | Exact page limit with parallel downloads and depth limit for links of unknown type |
| `warc-writer.test.ts` | WARC 1.1 record framing and per-record gzip, warcinfo, HTTP response blocks, digests, append mode, concurrent writes, file-backed bodies, revisit alias records |
| `filters.test.ts` | Resource-type guessing, domain restriction (`same-host` / `same-domain` / multi-label suffixes like `com.tr`), depth limits, pattern & extension filters, MIME filters |
| `url-rewriter.test.ts` | URL→file-path mapping, query hashing, illegal-character & Windows reserved-name sanitization, path-length caps, HTML link rewriting, `data:` / `mailto:` / anchor preservation |
| `state-manager.test.ts` | Project CRUD, URL lifecycle (pending/completed/failed + retry), ETag/Last-Modified validators, schema migration from older DBs, settings persistence, log storage & pruning |
| `project-index.test.ts` | Locating the local entry page (`index.html` / `index.htm`) for opening a mirrored project in the browser |
| `mirror-server.test.ts` | Local HTTP mirror server: host-root serving for subdirectory sites, directory redirects, clean URLs, query-string entry pages, MIME types, byte ranges, traversal blocking |
| `html-parser.test.ts` | Link classification: stylesheets, icons, fonts, `modulepreload` and JS `prefetch`/`preload` chunks |
| `scheduler.test.ts` | Cron validation, invalid-expression errors, rescheduling, trigger firing, stop/cleanup |
| `storage.test.ts` | File writing, MIME-based extension fixing (`.php` → `.html`), collision uniquification per owner URL, URL→path mappings, canonical URL matching |
| `module-inliner.test.ts` | Import rewriting (static, re-export, literal & backtick dynamic imports), `import.meta.url` / `import.meta.resolve()`, root-relative Vite asset rewriting, inlining graphs as `data:` URLs, dynamic-import cycle bridging, runtime `modulepreload` guard injection |
| `ajax-bridge.test.ts` | Snapshot bridge script generation, injection point, `</script>` escaping, replaying `fetch()` and `XMLHttpRequest` GET calls, pass-through for misses and non-GET requests |
| `js-parser.test.ts` | ES module import/export and dynamic import discovery, ignoring bare package specifiers |
| `renderer.test.ts` | Renderer error when not started, browser launch args (sandbox, proxy), capturable API content types |
| `crawler.test.ts` | Render failure counter and capped warning log |
| `text-encoding.test.ts` | Legacy charset detection and UTF-8 normalization for HTML/CSS, leaving other bytes untouched |

Integration test: `npm run test:spa` runs the CLI with `--js --ajax --warc` against the fixture server in `tests/react-spa/`, validates the exported `.warc.gz`, then opens the saved React SPA, module graph and Vite-style cycle pages from local files in Chromium. It needs a local Chrome/Chromium (set `CHROMIUM_PATH` or install Chrome/Chromium).

Run everything before opening a PR:

```bash
npm run lint && npm run typecheck && npm test
```

## Continuous Integration

`.github/workflows/ci.yml` runs on every push and pull request:

1. `npm ci --ignore-scripts` (native module builds are not needed for checks)
2. `npm run lint`
3. `npm run typecheck`
4. `npm test`

## Packaging

```bash
npm run build:win    # Windows installer (NSIS)
npm run build:mac    # macOS dmg
npm run build:linux  # Linux AppImage + deb

npm run build:unpack # Unpackaged app directory (quick smoke test)
```

On Windows without a code-signing certificate use:

```bash
npm run build:win:unsigned
```

Artifacts are written to the `dist/` folder.

## Releasing

Installers are published to GitHub Releases (see the `publish:` block in `electron-builder.yml`). Installed apps then pick them up automatically through electron-updater.

### GitHub Actions (recommended)

Run the **Release** workflow from the Actions tab and enter a version (e.g. `0.52.0`). It:

1. bumps `package.json` + `package-lock.json` (`npm version`, no local tag),
2. regenerates the `CHANGELOG.md` section for that version,
3. commits as `chore(release): v<version> [skip ci]` and pushes the `v<version>` tag,
4. builds Windows / macOS / Linux installers and creates the GitHub Release.

The build job fails if the tag and `package.json` version disagree.

Pushing a tag by hand (`git tag v0.52.0 && git push origin v0.52.0`) still works, but bump `package.json` first — otherwise the build job stops with a version mismatch.

### Manual (local) release

```bash
# 1. Bump the version (updates package.json + package-lock.json and tags git)
npm version patch   # or minor / major

# 2. Build and publish artifacts to GitHub Releases
#    Windows (PowerShell):
$env:GH_TOKEN = "github_pat_..."
npm run build:win -- --publish always

#    macOS / Linux (bash):
GH_TOKEN=github_pat_... npm run build:mac -- --publish always
GH_TOKEN=github_pat_... npm run build:linux -- --publish always
```

Notes on auto-update:

- The token needs the `repo` scope. `electron-builder` uploads the installers plus the `latest.yml` / `latest-mac.yml` metadata that electron-updater reads.
- **Windows (NSIS)** — auto-update works for unsigned builds too (Windows shows a SmartScreen warning on first install).
- **macOS** — auto-update requires a signed **and** notarized build; unsigned dmg installs will not self-update.
- **Linux** — AppImage supports auto-update; deb packages do not (update via your package manager).
- Development builds (`npm run dev`) skip the update check.
- Users can always check manually via **Settings → Check for Updates**, and choose **Download → Restart & Install** from the in-app notification.

## Tech Stack

- **Electron** — Cross-platform desktop shell
- **Vue 3 + Vuetify** — Modern, clean UI
- **TypeScript** — Type-safe codebase
- **Cheerio + PostCSS** — HTML/CSS parsing and asset discovery
- **Puppeteer Core** — Drives your installed Chrome/Chromium for JS rendering
- **undici** — HTTP client with proxy support
- **SQLite (better-sqlite3)** — Resume state, projects, and settings storage

## Project Structure

```
src/
  main/       Electron main process — window, tray, IPC handlers
  preload/    Context-isolated bridge exposed to the renderer as window.api
  renderer/   Vue 3 + Vuetify UI — views, components, Pinia stores, i18n (8 locales)
  core/       Crawling engine — crawler, downloader (undici + cookie jar),
              filters, parsers (HTML/CSS/JS/SVG), storage, URL rewriter,
              robots.txt, WARC writer, state manager (SQLite), JS renderer (Puppeteer Core)
scripts/      CLI entry — same engine, plain Node.js (no Electron needed)
```

## Technical Notes

- **Open in Browser** — A loopback HTTP server serves the mirror, so root-relative paths and client-side routers (for example VitePress) work. It closes when the project is deleted or its folder changes.
- **SPA and AJAX snapshots** — Pages are rendered through Puppeteer Core. Successful JSON/text XHR and fetch responses (first per URL) are saved and replayed by a small bridge script. ES-module scripts, split bundles and dynamic imports are inlined so they work from local files. Static circular imports, computed dynamic imports, computed asset paths and Web Workers may still need a real web server.
- **Incremental runs** — Conditional requests with ETag / Last-Modified (304-aware).
- **WARC** — WARC 1.1. The archive keeps the original server responses (before URL rewriting or charset normalization), rendered pages and captured AJAX snapshots; offline-only helpers are not part of it. Directory index pages are stored once, with small `revisit` records for the other URL forms (`/` ↔ `/index.html`, `/docs/` ↔ `/docs/index.html`). Exports were checked with ReplayWeb.page 2.6.0.
- **Local data** — Projects, settings and logs live in a SQLite database in the Electron user-data folder; the CLI keeps its state in `<out>/.webscoop-state.json`.

## Development Troubleshooting

- **Build fails with a Node version warning** - This project targets Node.js 26 LTS; older versions are unsupported.
- **`npm run dev` fails with "Electron uninstall"** - Electron's binary was not downloaded. This can happen when npm's `allowScripts` blocks Electron's postinstall. Run `node node_modules/electron/install.js`, then retry `npm run dev`. The `allowScripts` entry for `electron@<version>` should also be present in `package.json`.
- **Auto-update doesn't trigger** — It only works for installed (packaged) builds published to GitHub Releases; dev builds skip it, and macOS builds must be signed and notarized.
