# WebScoop

Open-source, cross-platform website mirroring tool for offline browsing. A modern alternative to HTTrack, WebReaper, and Cyotek WebCopy.

**Website:** https://webscoop.midilli.tech

<p align="center">
  <img src="screenshot.png" alt="WebScoop screenshot" width="900" />
</p>

## Quick Start

- Download the latest release for your OS from [GitHub Releases](https://github.com/MIDILLI-Tech/WebScoop/releases/latest) and install it.
- In the latest release, pick the file that matches your OS (Windows: `webscoop-<version>-setup.exe`, macOS: `webscoop-<version>-arm64.dmg` or `webscoop-<version>-x64.dmg`, Linux: `webscoop-<version>.AppImage` or `webscoop_<version>_amd64.deb`).
- Or run from source: clone, `npm install`, then `npm run dev`.

## Features

- **Full Website Mirroring** — Download entire websites with all assets for offline use
- **Single Page Download** — Grab just one page with all its dependencies (UI preset or `--single` CLI flag)
- **CLI Support** — Scriptable downloads from the terminal with the same engine as the desktop app
- **JavaScript Rendering** — Capture SPA/JS-heavy sites using your installed Chrome/Chromium via Puppeteer Core
- **SPA & AJAX Snapshots** — Optional `--ajax` / "Capture AJAX / API responses" setting saves successful JSON/text API responses for offline replay; saved ES-module scripts, including split bundles and dynamic imports, also work offline
- **Open in Browser** — Completed mirrors open through a built-in loopback HTTP server while WebScoop is open, so root-relative paths and client-side routers (for example VitePress) work. The option appears when the mirror has an `index.html`. The server closes when the project is deleted or its folder changes.
- **Smart URL Rewriting** — All links converted to relative local paths after the crawl for seamless offline browsing
- **Resume & Pause** — Interrupt and continue downloads without losing progress (survives app restarts)
- **Crash-Safe** — Per-file progress persists across crashes and restarts; failed files can be retried with one click
- **Incremental Updates** — Scheduled re-runs can fetch *only changed files* using ETag / Last-Modified conditional requests (304-aware)
- **Auto-Update** — In-app update notification, download and restart-to-install
- **Selective Filters** — Include/exclude by file type, URL pattern (regex), depth, and MIME type
- **Scheduled Downloads** — Recurring crawls with cron expressions; runs fire automatically while the app is open
- **Concurrent Downloads** — Adjustable parallel download count, changeable live during a crawl
- **Download Speed Limit & Request Delay** — Polite crawling with global throttling
- **Live Feedback** — Taskbar/dock progress, desktop notifications on completion, and per-project logs that persist across restarts
- **Authentication Support** — Basic auth, cookie import, or interactive login via a built-in browser window (login cookies are scoped to the target site only)
- **Proxy Support** — Route downloads and headless-browser traffic through an HTTP proxy
- **robots.txt Respect** — Ethical crawling by default, with option to override
- **System Tray** — Optional minimize-to-tray on close (Windows, macOS, Linux)
- **Multilingual UI** — German, English, Spanish, French, Portuguese, Russian, Turkish and Chinese (easily extensible)
- **Dark/Light Theme** — Material Design interface with theme switching

## Tech Stack

- **Electron** — Cross-platform desktop shell
- **Vue 3 + Vuetify** — Modern, clean UI
- **TypeScript** — Type-safe codebase
- **Cheerio + PostCSS** — HTML/CSS parsing and asset discovery
- **Puppeteer Core** — Drives your installed Chrome/Chromium for JS rendering
- **undici** — HTTP client with proxy support
- **SQLite (better-sqlite3)** — Resume state, projects, and settings storage

## Requirements

- **Node.js 26 LTS** or newer (`node -v` to check)
- npm (bundled with Node.js)
- Google Chrome, Chromium, or Microsoft Edge — required only for the optional JavaScript rendering feature. On Windows/macOS it is auto-detected; on exotic setups you can point WebScoop to the executable manually (see below).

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
npm test            # vitest run — unit tests in src/core/__tests__/
npm run test:watch  # vitest in watch mode

# Build production bundles into out/ (does NOT create an installer)
npm run build

# Preview the production build
# NOTE: preview serves the existing out/ folder — run `npm run build` first
# if you changed code, otherwise you will see a stale version.
npm run preview
```

## Testing

Unit tests live in `src/core/__tests__/` and run with [Vitest](https://vitest.dev):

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

## CLI Usage

The crawling engine can also be used directly from the terminal — no app window, no Electron needed. It runs on a plain Node.js 26+ installation.

```bash
# Full site mirror (default depth 3)
npm run cli -- https://example.com

# Mirror + optional WARC archive next to the output folder
npm run cli -- https://example.com --warc

# Single page + its assets only
npm run cli -- https://docs.example.com --single

# JavaScript-rendered crawl for SPA sites
npm run cli -- https://app.example.com --js

# JS-rendered crawl + static snapshots of XHR/fetch API responses
npm run cli -- https://app.example.com --js --ajax

# Common options
npm run cli -- https://example.com -o D:\mirrors\example -d 5 -c 8 --delay 200
```

All options:

| Option | Description |
| --- | --- |
| `-o, --out <dir>` | Output directory (default `./webscoop-output/<host>`) |
| `-d, --depth <n>` | Max link depth (default 3, `0` = unlimited) |
| `-p, --max-pages <n>` | Max pages (`0` = unlimited) |
| `-c, --concurrency <n>` | Parallel downloads (default 4) |
| `--delay <ms>` | Delay between requests (default 150) |
| `--speed-limit <kbps>` | Global speed limit (`0` = unlimited) |
| `-u, --user-agent <str>` | Custom User-Agent |
| `--timeout <s>`, `--retries <n>` | Request timeout / retry count |
| `--domain <mode>` | `same-host` \| `same-domain` \| `any` |
| `--include-ext`, `--exclude-ext <list>` | Extension filters (`.png,.jpg`) |
| `--js`, `--chromium-path <p>` | Enable JS rendering with Chrome/Chromium |
| `--ajax` | Snapshot successful (2xx) JSON/text XHR/fetch responses (first per URL) and replay them offline in the saved page (requires `--js`) |
| `--no-sandbox` | Disable Chromium's sandbox (only for root/Docker or restricted Linux setups) |
| `--ignore-robots` | Ignore robots.txt (default: respect it) |
| `--single` | Single page mode: start page + assets only |
| `--warc` | Also save a WARC 1.1 archive next to the output folder (`<out>.warc.gz`) |

Interrupted crawls **resume automatically**: re-running the same command with the same output directory continues from `<out>/.webscoop-state.json`.

## WARC Archive (Optional)

For archive tools, WebScoop can also save the crawl as a standard WARC 1.1 archive. The offline folder is still created as usual; the archive is an extra file.

- **Desktop app** — turn on **Also save a WARC archive** in the project's **Config → General** tab.
- **CLI** — pass `--warc`. The archive is written to `<output>.warc.gz`, next to the output folder.
- The archive keeps the original server responses (before URL rewriting or charset normalization), rendered pages from JS rendering, and captured AJAX snapshots. Offline-only helpers injected into the local HTML files are not part of the archive.
- Resumed and incremental crawls append new captures to the existing archive. A fresh full crawl replaces it.
- Directory index pages are stored once, with small WARC `revisit` records for the other URL forms (`/` ↔ `/index.html`, `/docs/` ↔ `/docs/index.html`, etc.) so links that use another form still resolve in replay tools.

WebScoop does not include a WARC viewer. Open the `.warc.gz` file with [ReplayWeb.page](https://replayweb.page/) (drag and drop it onto the page) or host it with a tool such as pywb. Exported archives were checked with ReplayWeb.page 2.6.0: pages, styles, scripts, images, directory links, and JS-rendered SPA snapshots with captured API data replay with the origin site offline.

<p align="center">
  <img src="screenshot-warc.png" alt="WARC archive option in the project config" width="900" />
</p>

## Setting the Chromium Path (JS Rendering)

1. Open **Settings → Chromium / JS Rendering**
2. Either click **Auto-detect**, or type/paste the full executable path, or click the **file-browse button** and pick `chrome.exe` / `chromium` / `msedge.exe`
3. Click **Save**

WebScoop uses this path first and falls back to auto-detection if it is invalid.

Typical paths:

| Platform | Example |
| --- | --- |
| Windows | `C:\Program Files\Google\Chrome\Application\chrome.exe` |
| macOS | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` |
| Linux | `/usr/bin/google-chrome`, `/usr/bin/chromium` |

## Authentication

All three methods are configured per project under **Project Settings → Authentication**:

- **Interactive Login (Form Login)** — Enter the login URL, click **Open Login Window**, sign in in the mini-browser, then click **OK — I'm Logged In**. WebScoop captures the session cookies and reuses them for downloads and JS rendering. Cookies are scoped to the target site only.
- **Cookie Import** — Paste cookies copied from your own browser directly into the field.
- **HTTP Basic Auth** — Simple username & password, sent as the `Authorization` header.

## Where Is My Data?

- **Projects, schedule state, settings, crawl logs** — SQLite database in the Electron user-data folder:
  - Windows: `%APPDATA%\WebScoop\webscoop.db`
  - macOS: `~/Library/Application Support/WebScoop/webscoop.db`
  - Linux: `~/.config/WebScoop/webscoop.db`
- **Downloaded websites** — by default under your OS *Downloads* folder, one subfolder per project (configurable per project and in Settings)
- **Optional WARC archive** — saved as `<output>.warc.gz` next to the project's download folder (a sibling file, not inside the mirror folder) when WARC export is enabled; the Log tab prints the full path

## Troubleshooting

- **"No Chromium installation found" during a crawl** — Set the browser path manually in Settings (section above), make sure JS Rendering is enabled in the project's config, and save before starting.
- **Chromium sandbox fails to start** — Chromium keeps its sandbox on by default. If Chromium cannot start as root, in Docker, or on a restricted Linux system, enable **Disable Chromium sandbox** in Settings (or pass `--no-sandbox` to the CLI). Only do this on systems you trust.
- **Tray icon not showing on Linux** — Your desktop environment must support the StatusNotifierItem/AppIndicator protocol (GNOME needs an extension such as AppIndicator support). Without it, closing the window will simply quit the app.
- **Some pages look broken offline** — Sites loading assets from third-party domains may need *Domain Restriction* set to "Any domain" in the project filters so those assets get mirrored too.
- **Saved module-based page still looks broken offline** — Saved module scripts, split chunks and dynamic imports are made to work offline. For pages that read `location.pathname` or use root-relative URLs (for example VitePress), use **Open in Browser**, which serves the mirror from a local HTTP server while the app is running. Static circular imports, computed dynamic imports, computed asset paths and Web Workers may still need a real web server.
- **Build fails with a Node version warning** - This project targets Node.js 26 LTS; older versions are unsupported.
- **`npm run dev` fails with "Electron uninstall"** - Electron's binary was not downloaded. This can happen when npm's `allowScripts` blocks Electron's postinstall. Run `node node_modules/electron/install.js`, then retry `npm run dev`. The `allowScripts` entry for `electron@<version>` should also be present in `package.json`.
- **"Update check failed" in Settings** — The app queries GitHub Releases; corporate proxies or rate limits can block it. Auto-update itself is unaffected once an installer is published.
- **Auto-update doesn't trigger** — It only works for installed (packaged) builds published to GitHub Releases; dev builds skip it, and macOS builds must be signed and notarized.

## License

MIT
