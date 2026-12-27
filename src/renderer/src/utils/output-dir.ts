/** Windows cannot open folders whose name ends with a dot ("Example Inc."). */
export function sanitizeFolderName(name: string): string {
  return name
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.+$/, '_')
    .toLowerCase()
    // "İ" becomes an i with a second, separate dot
    .replace(/i\u0307/g, 'i') || 'project'
}

/** Full output directory of a project: base directory / sanitized project name. */
export function projectOutputDir(baseDir: string, name: string): string {
  if (!baseDir || !name) return ''
  return baseDir + (baseDir.includes('\\') ? '\\' : '/') + sanitizeFolderName(name)
}
