import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const cli = resolve('scripts/cli.ts')
const tsx = pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href
let cwd: string
let port: number
const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('page'))

beforeAll(async () => {
  cwd = mkdtempSync(join(tmpdir(), 'webscoop-cli-'))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  port = (server.address() as AddressInfo).port
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
  rmSync(cwd, { recursive: true, force: true })
})

function run(...args: string[]): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', tsx, cli, ...args], { cwd })
    let output = ''
    child.stdout.on('data', (data) => (output += data))
    child.stderr.on('data', (data) => (output += data))
    child.on('close', (code) => done({ code, output }))
  })
}

describe('command line', () => {
  it.concurrent.each([
    [['-o'], '-o needs a value'],
    [['-o', '--single'], '-o needs a value'],
    [['--chromium-path', 'missing-browser'], 'no browser found at "missing-browser"'],
    [['--delay', '99999999999'], '--delay needs a number between 0 and 2147483647'],
    [['--js=yes'], '--js does not take a value']
  ])('refuses %j', async (args, message) => {
    const { code, output } = await run('127.0.0.1:9', ...args)
    expect(output).toContain(message)
    expect(code).toBe(1)
  }, 30_000)

  it.concurrent('reads --option=value and keeps ports apart in the default folder', async () => {
    const { code, output } = await run(`http://127.0.0.1:${port}/`, '--depth=2', '--delay=0', '--retries=0')
    expect(output).toContain('mirror (depth 2)')
    expect(code).toBe(0)
    expect(existsSync(join(cwd, 'webscoop-output', `127.0.0.1_${port}`, '127.0.0.1', 'index.html'))).toBe(true)
  }, 30_000)

  it.concurrent('adds https:// to an address without it', async () => {
    const { output } = await run('127.0.0.1:9', '--single', '--retries=0', '--ignore-robots', '-o', 'x')
    expect(output).toContain('Target : https://127.0.0.1:9')
  }, 30_000)
})
