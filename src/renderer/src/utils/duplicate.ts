interface ProjectLike {
  name: string
  url: string
  outputDir: string
  config: unknown
  schedule?: unknown
}

const COPY_SUFFIX = / \(copy(?: \d+)?\)$/

/** "Site" → "Site (copy)" → "Site (copy 2)", skipping values already in use. */
export function nextCopyName(value: string, taken: string[]): string {
  const base = value.replace(COPY_SUFFIX, '')
  const used = new Set(taken.map((entry) => entry.toLowerCase()))
  for (let n = 1; ; n++) {
    const candidate = `${base} (copy${n > 1 ? ` ${n}` : ''})`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

/** Data for a copy that never shares its name or folder with another project. */
export function duplicateProjectData<T extends ProjectLike>(
  project: T,
  projects: ProjectLike[]
): Pick<T, 'url' | 'name' | 'outputDir' | 'config' | 'schedule'> {
  const clone = <V>(value: V): V => (value === undefined ? value : JSON.parse(JSON.stringify(value)))
  return {
    url: project.url,
    name: nextCopyName(project.name, projects.map((p) => p.name)),
    outputDir: project.outputDir
      ? nextCopyName(project.outputDir, projects.map((p) => p.outputDir))
      : '',
    config: clone(project.config),
    schedule: clone(project.schedule)
  }
}
