import { existsSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { urlToFilePath } from './url-rewriter'

const INDEX_FILE_RE = /^index\.html?$/i

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true

async function findIndexInDir(dir: string): Promise<string | null> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const matches = entries
      .filter((entry) => entry.isFile() && INDEX_FILE_RE.test(entry.name))
      .sort((a, b) => {
        const aHtml = a.name.toLowerCase() === 'index.html' ? 0 : 1
        const bHtml = b.name.toLowerCase() === 'index.html' ? 0 : 1
        return aHtml - bHtml
      })
    return matches.length > 0 ? join(dir, matches[0].name) : null
  } catch {
    return null
  }
}

/**
 * Resolve the local entry page for a mirrored project. Prefers the start URL's
 * own file (e.g. <output>/<host>/index.html or article.html) and falls back to the
 * shallowest index.html/index.htm found in the output folder.
 */
export async function findProjectIndexFile(
  outputDir: string,
  projectUrl: string
): Promise<string | null> {
  if (!outputDir || !existsSync(outputDir)) return null

  // 1. Start page mapped by the crawler (host/path/index.html).
  try {
    const startFile = join(outputDir, urlToFilePath(projectUrl))
    // /docs/2.1 is saved as a folder, /start.php as start.php.html
    const saved = [join(startFile, 'index.html'), startFile, `${startFile}.html`].find(isFile)
    if (saved) return saved
  } catch {
    // Fall through to the directory scan.
  }

  // 2. Shallowest index file in the output tree (breadth-first).
  const queue: string[] = [outputDir]
  let visited = 0
  while (queue.length > 0 && visited < 5000) {
    const dir = queue.shift() as string
    visited++
    const index = await findIndexInDir(dir)
    if (index) return index

    try {
      const entries = await readdir(dir, { withFileTypes: true })
      const dirs = entries
        .filter((entry) => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))
      for (const sub of dirs) queue.push(join(dir, sub.name))
    } catch {
      // Ignore unreadable directories and continue the scan.
    }
  }

  return null
}
