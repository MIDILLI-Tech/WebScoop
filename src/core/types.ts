/* ------------------------------------------------------------------ */
/*  WebScoop — Shared type definitions                                */
/* ------------------------------------------------------------------ */

export interface CrawlProject {
  id: string
  name: string
  url: string
  outputDir: string
  status: ProjectStatus
  config: CrawlConfig
  stats: CrawlStats
  schedule?: ScheduleConfig
  createdAt: string
  updatedAt: string
}

export type ProjectStatus =
  | 'idle'
  | 'crawling'
  | 'paused'
  | 'completed'
  | 'error'
  | 'scheduled'

export interface CrawlConfig {
  maxDepth: number
  maxPages: number
  maxFileSize: number
  concurrency: number
  requestDelay: number
  downloadSpeedLimit: number
  timeout: number
  userAgent: string
  respectRobotsTxt: boolean
  enableJsRendering: boolean
  jsRenderWaitTime: number
  /** Also save the pages listed in the site's sitemap, linked or not. */
  useSitemap?: boolean
  /** Snapshot XHR/fetch responses as static files (requires JS rendering). */
  captureAjax?: boolean
  /** Also save a WARC 1.1 archive (.warc.gz) next to the output folder. */
  exportWarc?: boolean
  chromiumPath?: string
  /** Disable Chromium's process sandbox (only for root/Docker/restricted Linux). */
  chromiumNoSandbox?: boolean
  domainRestriction: 'same-host' | 'same-domain' | 'any'
  /** CDN domains whose files (images, styles, scripts, ...) may be downloaded. */
  allowedAssetDomains?: string[]
  maxExternalDepth: number
  maxExternalPages: number
  filters: FilterConfig
  auth?: AuthConfig
  proxy?: ProxyConfig
  retries: number
  retryDelay: number
}

export interface FilterConfig {
  includePatterns: string[]
  excludePatterns: string[]
  includeExtensions: string[]
  excludeExtensions: string[]
  includeMimeTypes: string[]
  excludeMimeTypes: string[]
}

export interface AuthConfig {
  type: 'none' | 'basic' | 'cookie' | 'form-login'
  username?: string
  password?: string
  cookies?: string
  loginUrl?: string
  headers?: Record<string, string>
}

export interface ProxyConfig {
  host: string
  port: number
  username?: string
  password?: string
  protocol: 'http' | 'https' | 'socks5'
}

export interface ScheduleConfig {
  enabled: boolean
  cron: string
  incrementalOnly: boolean
  lastRun?: string
  nextRun?: string
}

export interface CrawlStats {
  totalUrls: number
  downloadedUrls: number
  failedUrls: number
  skippedUrls: number
  /** Files of an update run that did not change on the server (HTTP 304). */
  unchangedUrls?: number
  totalBytes: number
  filesDownloaded: number
  /** Files of earlier runs that are still part of the copy, per type. */
  kept?: Record<string, { count: number; bytes: number }>
  /** Pages where JS rendering failed and fell back to a static download. */
  renderFailures?: number
  /** Set when nothing answered over https:// but the same address does over http://. */
  httpFallback?: { from: string; to: string }
  startTime?: string
  endTime?: string
  duration?: number
  currentUrl?: string
  downloadSpeed?: number
  byType: Record<string, { count: number; bytes: number }>
}

export interface QueueItem {
  /** Depth to use when a URL of unknown type turns out to be a page. */
  pageDepth?: number
  url: string
  parentUrl: string | null
  depth: number
  priority: number
  type: ResourceType
  retries: number
}

export type ResourceType =
  | 'html'
  | 'css'
  | 'js'
  | 'image'
  | 'font'
  | 'media'
  | 'other'

export interface DownloadResult {
  url: string
  localPath: string
  statusCode: number
  contentType: string
  size: number
  success: boolean
  error?: string
  headers: Record<string, string>
  /** Address that delivered the response, after following redirects. */
  finalUrl?: string
  /** Conditional request hit (HTTP 304) — the local copy is still current. */
  notModified?: boolean
}

export interface DiscoveredUrl {
  url: string
  type: ResourceType
  sourceUrl: string
  sourceAttribute: string
}

export interface CrawlEvent {
  type: CrawlEventType
  data: unknown
  timestamp: string
}

export type CrawlEventType =
  | 'url-queued'
  | 'download-start'
  | 'download-complete'
  | 'download-error'
  | 'download-progress'
  | 'parse-complete'
  | 'crawl-complete'
  | 'crawl-paused'
  | 'crawl-resumed'
  | 'crawl-error'
  | 'stats-update'
  | 'warc-export'
  | 'log'

export interface LogEntry {
  level: 'info' | 'warn' | 'error' | 'debug'
  message: string
  url?: string
  timestamp: string
  details?: unknown
}

export interface AppSettings {
  language: string
  theme: 'light' | 'dark' | 'system'
  uiSize: 'minimal' | 'compact' | 'large'
  defaultOutputDir: string
  defaultConcurrency: number
  defaultDownloadSpeedLimit: number
  defaultUserAgent: string
  defaultMaxDepth: number
  chromiumPath: string
  chromiumInstalled: boolean
  chromiumNoSandbox: boolean
  respectRobotsTxt: boolean
  proxyEnabled: boolean
  proxyHost: string
  proxyPort: number
  proxyUsername: string
  proxyPassword: string
  maxLogEntries: number
  minimizeToTray: boolean
  checkForUpdates: boolean
  autoResumeOnLaunch: boolean
  defaultRequestDelay: number
}

/* ------------------------------------------------------------------ */
/*  Default values                                                     */
/* ------------------------------------------------------------------ */

/** A file saved by this or an earlier crawl run, as kept in the URL state. */
export interface SavedFile {
  url: string
  /** Path relative to the output root. */
  localPath: string
  contentType: string | null
  /** True once the links inside the file point to local paths. */
  rewritten: boolean
  /** Bytes when it was downloaded; unknown to the CLI. */
  size?: number | null
}

/** An empty or zero timeout would wait forever for a server that never answers. */
export const requestTimeout = (timeout: number | undefined): number =>
  timeout && timeout > 0 ? timeout : 30_000

export const DEFAULT_USER_AGENT =
  'WebScoop/1.0 (https://github.com/MIDILLI-Tech/webscoop)'

// Older builds shipped abbreviated or differently-cased UA defaults. Normalize
// them on read so existing projects and settings pick up the canonical value.
const LEGACY_USER_AGENTS = new Set([
  'WebScoop/1.0',
  'WebScoop/1.0 (https://github.com/webscoop/webscoop)',
  'WebScoop/1.0 (https://github.com/midilli-tech/webscoop)'
])

export function normalizeUserAgent(userAgent: string): string {
  return LEGACY_USER_AGENTS.has(userAgent.trim()) ? DEFAULT_USER_AGENT : userAgent
}

export function defaultCrawlConfig(): CrawlConfig {
  return {
    maxDepth: 5,
    maxPages: 0,
    maxFileSize: 100 * 1024 * 1024,
    concurrency: 4,
    requestDelay: 100,
    downloadSpeedLimit: 0,
    timeout: 30_000,
    userAgent: DEFAULT_USER_AGENT,
    respectRobotsTxt: true,
    useSitemap: false,
    enableJsRendering: false,
    jsRenderWaitTime: 3000,
    captureAjax: false,
    exportWarc: false,
    chromiumNoSandbox: false,
    domainRestriction: 'same-host',
    allowedAssetDomains: [],
    maxExternalDepth: 1,
    maxExternalPages: 25,
    filters: {
      includePatterns: [],
      excludePatterns: [],
      includeExtensions: [],
      excludeExtensions: [],
      includeMimeTypes: [],
      excludeMimeTypes: []
    },
    retries: 3,
    retryDelay: 1000
  }
}

export function defaultStats(): CrawlStats {
  return {
    totalUrls: 0,
    downloadedUrls: 0,
    failedUrls: 0,
    skippedUrls: 0,
    totalBytes: 0,
    filesDownloaded: 0,
    renderFailures: 0,
    byType: {}
  }
}

export function defaultAppSettings(): AppSettings {
  return {
    language: 'en',
    theme: 'system',
    uiSize: 'compact',
    defaultOutputDir: '',
    defaultConcurrency: 4,
    defaultDownloadSpeedLimit: 0,
    defaultUserAgent: DEFAULT_USER_AGENT,
    defaultMaxDepth: 5,
    chromiumPath: '',
    chromiumInstalled: false,
    chromiumNoSandbox: false,
    respectRobotsTxt: true,
    proxyEnabled: false,
    proxyHost: '',
    proxyPort: 8080,
    proxyUsername: '',
    proxyPassword: '',
    maxLogEntries: 10_000,
    minimizeToTray: false,
    checkForUpdates: true,
    autoResumeOnLaunch: false,
    defaultRequestDelay: 100
  }
}
