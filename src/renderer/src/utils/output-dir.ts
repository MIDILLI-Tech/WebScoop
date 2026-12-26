export function sanitizeFolderName(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, '_').toLowerCase() || 'project'
}

/** Full output directory of a project: base directory / sanitized project name. */
export function projectOutputDir(baseDir: string, name: string): string {
  if (!baseDir || !name) return ''
  return baseDir + (baseDir.includes('\\') ? '\\' : '/') + sanitizeFolderName(name)
}
