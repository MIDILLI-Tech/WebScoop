import type { WarcExportInfo } from '../stores/download-store'

/** Format a byte count for compact display (for example "8.9 MB"). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0)} ${units[i]}`
}

/** Short label for a WARC export outcome. */
export function warcStatusLabel(
  info: WarcExportInfo | null,
  t: (key: string) => string
): string {
  const status = info?.status
  if (status === 'saved') return t('warc.warcSaved')
  if (status === 'empty') return t('warc.warcEmpty')
  if (status === 'failed') return info?.responses ? t('warc.warcIncomplete') : t('warc.warcFailed')
  return t('warc.warcPath')
}

/** Show the archive in its folder; the main process falls back to the parent folder. */
export function revealWarc(path: string | undefined | null): Promise<void> {
  if (!path) return Promise.resolve()
  return window.api.openInExplorer(path)
}

export function copyWarcPath(path: string | undefined | null): void {
  if (path) navigator.clipboard.writeText(path).catch(() => {})
}
