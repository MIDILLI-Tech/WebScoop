import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findProjectIndexFile } from '../project-index'

const dirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'webscoop-index-'))
  dirs.push(dir)
  return dir
}

function touch(filePath: string): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, '<html></html>')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('findProjectIndexFile', () => {
  it('returns the host index for the project start URL', async () => {
    const outputDir = makeTempDir()
    const expected = join(outputDir, 'example.com', 'index.html')
    touch(expected)

    await expect(findProjectIndexFile(outputDir, 'https://example.com/')).resolves.toBe(expected)
  })

  it('uses the start path index when the project URL is a subdirectory', async () => {
    const outputDir = makeTempDir()
    touch(join(outputDir, 'example.com', 'index.html'))
    const expected = join(outputDir, 'example.com', 'docs', 'index.html')
    touch(expected)

    await expect(findProjectIndexFile(outputDir, 'https://example.com/docs/')).resolves.toBe(expected)
  })

  it('accepts index.htm and falls back to the shallowest nested index', async () => {
    const outputDir = makeTempDir()
    const expected = join(outputDir, 'example.com', 'guide', 'index.htm')
    touch(expected)

    await expect(findProjectIndexFile(outputDir, 'https://example.com/missing/')).resolves.toBe(expected)
  })

  it('finds a start page that has its own file name', async () => {
    const outputDir = makeTempDir()
    const article = join(outputDir, 'example.com', 'article.html')
    const script = join(outputDir, 'example.com', 'start.php.html')
    touch(article)
    touch(script)

    await expect(findProjectIndexFile(outputDir, 'https://example.com/article.html')).resolves.toBe(article)
    await expect(findProjectIndexFile(outputDir, 'https://example.com/start.php')).resolves.toBe(script)
  })

  it('returns null when the output folder has no index file', async () => {
    const outputDir = makeTempDir()
    touch(join(outputDir, 'example.com', 'style.css'))

    await expect(findProjectIndexFile(outputDir, 'https://example.com/')).resolves.toBeNull()
    await expect(findProjectIndexFile('', 'https://example.com/')).resolves.toBeNull()
    await expect(findProjectIndexFile(join(outputDir, 'missing'), 'https://example.com/')).resolves.toBeNull()
  })
})
