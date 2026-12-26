/**
 * A folder that no other project uses, so that two projects with the same name
 * do not overwrite each other: "site", "site_2", "site_3", ...
 */
export function freeOutputDir(outputDir: string, projects: Array<{ outputDir: string }>): string {
  if (!outputDir) return ''
  // Windows and macOS do not tell upper and lower case apart
  const key = (dir: string): string => dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const used = new Set(projects.map((project) => key(project.outputDir)))
  if (!used.has(key(outputDir))) return outputDir
  for (let n = 2; ; n++) {
    const candidate = `${outputDir.replace(/[\\/]+$/, '')}_${n}`
    if (!used.has(key(candidate))) return candidate
  }
}
