/**
 * Locale for dates: the app language, with the region of the user's system
 * when it uses the same language (en → en-GB, de → de-AT).
 */
export function regionalLocale(
  language: string,
  systemLocales: readonly string[] = navigator.languages
): string {
  return systemLocales.find((locale) => locale.split('-')[0] === language) ?? language
}

/** Date with hour and minute in the order the user's locale expects. */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  language: string,
  systemLocales?: readonly string[]
): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(regionalLocale(language, systemLocales), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date)
}

/** Time of a log line, in the app language. */
export function formatLogTime(
  timestamp: number,
  language: string,
  systemLocales?: readonly string[]
): string {
  return new Date(timestamp).toLocaleTimeString(regionalLocale(language, systemLocales))
}

/** Local date and time for copied logs, "2026-03-09 14:05:07": they may span several days. */
export function logTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  const two = (value: number): string => String(value).padStart(2, '0')
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-')
  return `${day} ${[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':')}`
}

/** When a project finished; for all others, when it last changed. */
export function projectDate(project: {
  status: string
  updatedAt?: string
  stats?: { endTime?: string } | null
}): string {
  return (project.status === 'completed' && project.stats?.endTime) || project.updatedAt || ''
}
