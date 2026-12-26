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

/** When a project finished; for all others, when it last changed. */
export function projectDate(project: {
  status: string
  updatedAt?: string
  stats?: { endTime?: string } | null
}): string {
  return (project.status === 'completed' && project.stats?.endTime) || project.updatedAt || ''
}
