# WebScoop

Open-source, cross-platform website mirroring tool for offline browsing. A modern alternative to HTTrack, WebReaper, and Cyotek WebCopy.

**Website:** https://webscoop.midilli.tech

<p align="center">
  <img src="screenshot.png" alt="WebScoop screenshot" width="900" />
</p>

## Quick Start

1. Download the latest version from [GitHub Releases](https://github.com/MIDILLI-Tech/WebScoop/releases/latest) and install it:

   | System | File |
   | --- | --- |
   | Windows | `webscoop-<version>-setup.exe` |
   | macOS (Apple silicon) | `webscoop-<version>-arm64.dmg` |
   | macOS (Intel) | `webscoop-<version>-x64.dmg` |
   | Linux | `webscoop-<version>.AppImage` or `webscoop_<version>_amd64.deb` |

2. Click **New Download → Wizard**, enter the website address and choose what to save.
3. Click **Create and Download**. When it is done, click **Open in Browser** to browse the saved site.

Even faster: enter the address under **Quick Start** on the home page. It downloads the whole site with the default settings. For a single page, turn on **Single page only** in the wizard.

## What Should I Download?

Every project has **Quick Presets** in its **Config** tab. Pick one, then save:

| Preset | What it saves | Use it for |
| --- | --- | --- |
| **Full Website** | Pages, images, styles and files, up to 10 clicks from the start page | Most websites |
| **Web App (SPA)** | The same, but opens each page in Chrome and also keeps content that loads later. Slower | Sites whose pages are empty after a normal download |
| **Images Only** | Only images, from pages up to 3 clicks away | Collecting pictures |
| **Single Page** | Only the page you entered, with its images and styles | Keeping one article |
| **Documents Only** | Web pages, PDF, Word and text files, without images and styles | Collecting documents |

Not sure? Start with **Full Website**. If the saved pages are empty or incomplete, try **Web App (SPA)**. It needs Google Chrome, Chromium or Microsoft Edge on your computer.

## Features

- **Offline browsing** — Links in the saved site point to your local copy
- **Pause and resume** — Continue later without starting over, even after a restart or crash; failed files can be retried with one click
- **Sitemap** — Also finds pages that no other page links to, if the website has a `sitemap.xml`
- **Updates** — Run a project again on a schedule and fetch only what changed
- **Filters** — Choose by file type, address, depth or website
- **Speed control** — Set the number of parallel downloads, a speed limit and a delay between requests
- **Websites with login** — Sign in through a built-in window, paste cookies, or use a username and password
- **WARC archive** — Optionally save an extra copy in the standard web-archive format
- **Proxy support** — Download through an HTTP proxy
- **Respects website rules** — Follows `robots.txt` unless you turn it off
- **Notifications and tray** — See progress in the taskbar and keep WebScoop running in the background
- **Your language and theme** — German, English, Spanish, French, Portuguese, Russian, Turkish and Chinese, in light and dark
- **Automatic updates** — WebScoop tells you when a new version is available; you can also check under **About** or **Settings**

## Websites with Login

Open the project's **Config → Login** tab:

- **Interactive Login** — Enter the login address, click **Open Login Window**, sign in, then click **OK — I'm Logged In**. The login is only used for this website.
- **Cookie Import** — Paste cookies copied from your own browser.
- **Basic** — Enter the username and password.

## WARC Archive (Optional)

WARC is a standard format for archiving websites. Turn on **Also save a WARC archive** in the wizard or in **Config → General**. The normal offline copy is still created; the archive is an extra `.warc.gz` file next to it.

- Continued and scheduled downloads add to the existing archive. A fresh full download replaces it.
- WebScoop does not open WARC files itself. Drag the file onto [ReplayWeb.page](https://replayweb.page/) to view it.

<p align="center">
  <img src="screenshot-warc.png" alt="WARC archive option in the project config" width="900" />
</p>

## Where Are My Files?

- **Downloaded websites** — In your *Downloads* folder, one folder per project. You can change this in the wizard, per project, or for all new projects in **Settings**.
- **WARC archives** — Next to the project's folder.
- **Projects, settings and logs**
  - Windows: `%APPDATA%\WebScoop`
  - macOS: `~/Library/Application Support/WebScoop`
  - Linux: `~/.config/WebScoop`

## Troubleshooting

- **Saved pages are empty or incomplete** — Use the **Web App (SPA)** preset and download again.
- **Links or menus do not work in the saved site** — Open it with **Open in Browser** instead of double-clicking the file, and keep WebScoop running.
- **Images or styles are missing** — They may come from another website. Set **Domain Restriction** to "Any domain" in the project's config.
- **"No Chromium installation found"** — Install Google Chrome, or choose your browser under **Settings → Chromium / JS Rendering**, then save. Typical locations are `C:\Program Files\Google\Chrome\Application\chrome.exe` (Windows), `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` (macOS) and `/usr/bin/google-chrome` (Linux).
- **The browser does not start on Linux** — On restricted systems you may need **Disable Chromium sandbox** in **Settings**. Only do this on systems you trust.
- **No tray icon on Linux** — Your desktop needs AppIndicator support (on GNOME, an extension). Without it, closing the window quits WebScoop.
- **"Could not check for updates"** — A company proxy or a missing connection can block the check. Try again later, or look at [GitHub Releases](https://github.com/MIDILLI-Tech/WebScoop/releases/latest).
- **The app does not update itself** — `.deb` packages are updated by downloading the new version. On macOS, automatic updates need a signed build.

## Command Line (Advanced)

WebScoop can also run from a terminal without the app window. This needs the source code and Node.js 26 or newer; see [CONTRIBUTING.md](CONTRIBUTING.md) for the setup.

```bash
npm run cli -- https://example.com                 # whole site, 3 clicks deep
npm run cli -- https://example.com --single        # one page
npm run cli -- https://app.example.com --js --ajax # web app
npm run cli -- https://example.com --warc          # plus a WARC archive
```

All options:

| Option | Description |
| --- | --- |
| `-o, --out <dir>` | Output directory (default `./webscoop-output/<host>`, or `<host>_<port>` when the address has a port) |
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
| `--sitemap` | Also save the pages listed in the site's sitemap; they count as depth 1 |
| `--warc` | Also save a WARC 1.1 archive next to the output folder (`<out>.warc.gz`) |

Run the same command with the same output folder to continue an interrupted download.

## Contributing

Building, testing and releasing are described in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
