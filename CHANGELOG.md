# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.99.1] - 2026-12-30

### Added
- allow files from extra CDN domains
- offer http when a site has no secure connection
- add https:// to addresses in the project form

### Fixed
- show images saved later instead of their placeholder
- rewrite links after tags such as <title-bar>
- find imports after a regex with a quote
- show a local placeholder for images that were not saved
- read data-opt-src in the parser and URL rewriter
- correct ten crawler, mirror and parser bugs
- write the date into copied and exported logs
- correct doubled and refuse foreign schemes in addresses

### Changed
- keep sass 1, which vite supports
- update dependency versions
- remove warc screenshot

## [0.99.0] - 2026-12-27

### Added
- add --sitemap to the command line
- add the sitemap option to the app
- save pages listed in the sitemap
- start in the language of the system
- reorganize project settings, explain presets and mirror whole sites from quick start
- improve project wizard, about page and theme readability
- sync browser server open/stop state across header and progress view
- add stop browser server control and running state
- align button heights, clickable logo with WebScoop wordmark, quick-start navigation
- show the WARC archive path in the app and close stale mirror servers
- open completed mirrors in the browser when index.html exists
- add optional WARC export for archive tools
- inline ES modules for offline file:// pages
- add offline AJAX replay bridge and enable sandbox by default

### Fixed
- write the Turkish İ correctly in folder names
- do not copy unsaved settings into a duplicate
- tell when no project matches the search
- show the login button in the language of the app
- replay synchronous and XML requests offline
- name subtitles, music, videos and archives by their type
- do not hang on scripts with many braces
- serve lazy images and page styles with working links
- read escaped characters in CSS addresses
- ignore a base address inside comments
- find names with Turkish and accented letters
- show errors of the sidebar and folder actions
- accept cookies pasted with their header name
- do not download package names as files
- do not download pingback and preconnect links
- keep the depth limit when pages are filtered out
- keep letters in old scripts and styles without an encoding
- filter fonts by their own format
- treat edu.tr and similar suffixes as separate sites
- resolve links of pages opened by a meta refresh
- keep file size limits below 1 MB
- do not wait forever when the timeout is left empty
- save more kinds of lazy and preloaded images
- save images of pages in iframe srcdoc attributes
- save files that scripts inside a page import
- keep the log view at the end after 10,000 lines
- save a changed setting when the window closes right away
- count files kept from earlier runs in the project numbers
- apply the extension filter to saved AJAX responses
- serve files of other hosts when opening a copy in the browser
- report rejected proxy logins and skip 401 pages in Chrome
- report the headers of replayed AJAX responses
- save pages with a dot and a long text in their address
- send __Secure- and __Host- login cookies
- use the proxy and keep the site's cookies in the login window
- open every mirror from the files tab
- tell when an update could not be downloaded
- show the real state of downloads and names in the app
- do not download without a proxy that is incomplete
- show all downloads in the tray and on the taskbar
- check command line options and separate ports
- count external pages, pauses and HTTP 408 correctly
- use the project timeout and GET answers in JS rendering
- keep logins across www redirects and renewed sessions
- apply robots.txt per site and keep its crawl-delay
- open mirrors whose start page has its own file name
- filter files without an extension by their content
- rewrite all image lists and leave non-link attributes alone
- keep the window, file list and schedules working in edge cases
- show correct progress and time for downloads started from the tray
- show errors when a folder or download cannot be opened
- handle redirects and errors in the login window
- replay saved AJAX responses for relative and URL object requests
- make JS rendering cope with dialogs, polling pages and bad cookies
- end crawls that break off with an error status
- keep saved copies and page limits in later runs
- read raw deflate responses and respect Retry-After
- match file type filters by content and as typed by users
- rewrite quoted CSS addresses, SVG files and noscript content
- follow links to the address a start page redirects to
- convert scripts with another charset to UTF-8
- keep saved files inside the output folder
- name saved files after their content instead of index.html
- save linked files correctly, keep projects apart and report failed downloads
- support proxies with a user name and password in JS rendering
- keep logins working, protect session cookies and handle changed projects
- keep saved links working, resume progress correct and downloads safe on exit
- recover from dropped downloads, cancel at once and follow redirects correctly
- guard unsaved settings, stop deleted crawls and repair schedules, copies and file list
- follow page links when only certain file types are included
- honor the default download folder in quick start and report start failures
- show completed status and add stop-server button in progress view
- enforce page and depth limits for links of unknown type
- make in-site navigation work in VitePress mirrors
- keep offline links intact across resumed and incremental crawls
- stop clipping switches; open mirrors over a local HTTP server
- align form layout and restore typography; update default user agent
- add WARC replay aliases for directory index URLs
- suppress runtime modulepreload links in offline pages
- support Vite module inlining, code-split cycles and root-relative assets offline

### Performance
- stream large WARC response bodies from disk

### Changed
- update dependency versions
- update broken screenshot

### Documentation
- refresh README screenshots
- simplify the README and move developer docs to CONTRIBUTING
- restore previous README screenshot
- trim verbose process descriptions from README
- update testing table with current test suite
- make feature list punctuation consistent
- simplify ES-module troubleshooting note
- shorten SPA and AJAX feature note
- simplify SPA and AJAX feature summary

### Testing
- add Vite-style offline SPA regression fixture

## [0.95.0] - 2026-12-22

### Added
- put numeric settings fields four per row and refresh README screenshot
- compact list items, wizard option layout and tray project controls
- scale full interface density and add wizard file/domain options
- add button size setting with compact default
- add empty or wizard choice when creating a new project
- add Web App (SPA) preset and screenshot env hooks
- add optional AJAX response snapshots for SPA rendering

### Fixed
- use WebScoop notification identity in dev and packaged builds
- set app name to WebScoop for Windows tray and taskbar

## [0.60.0] - 2026-12-19

### Added
- add Spanish, French, Portuguese, Russian and Chinese locales
- localize tray menu and notifications
- auto-discover locale JSON files

### Fixed
- use bash shell for Windows release version check
- normalize text encoding for HTML and CSS (#23)

### Changed
- v0.60.0 [skip ci]
- update dependency versions
- update dependencies and move puppeteer-core to v26
- bump minor/patch deps, sync version to 0.51.0 and harden release bump

### Documentation
- update website URL and add quick start

### Added
- locali

ze tray menu and notifications
- auto-discover locale JSON files

### Fixed
- normalize text encoding for HTML and CSS (#23)

### Changed
- update dependency versions
- update dependencies and move puppeteer-core to v26
- bump minor/patch deps, sync version to 0.51.0 and harden release bump

### Documentation
- update website URL and add quick start

## [0.51.0] - 2026-11-10

### Added
- initial public version of WebScoop

### Added

### Changed
- v0.51.0 [skip ci]

### Added

## [Unreleased]

### Changed

- Add conventional commit hooks and automated changelog generation.
