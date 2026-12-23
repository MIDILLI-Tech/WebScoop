import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { startFixtureServer } from './server.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
const outRoot = mkdtempSync(path.join(tmpdir(), 'webscoop-spa-'))
const warcFile = `${outRoot}.warc.gz`
const keepOutput = process.env.KEEP_OUTPUT === '1'

/** Minimal independent WARC 1.1 reader for the exported .warc.gz file. */
function parseWarcRecords(filePath) {
  const text = gunzipSync(readFileSync(filePath))
  const records = []
  let offset = 0
  while (offset < text.length) {
    const headerEnd = text.indexOf('\r\n\r\n', offset)
    if (headerEnd < 0) throw new Error('WARC header terminator not found')
    const lines = text.subarray(offset, headerEnd).toString('utf-8').split('\r\n')
    if (lines[0] !== 'WARC/1.1') throw new Error(`Unexpected WARC version: ${lines[0]}`)
    const headers = {}
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(':')
      if (colon <= 0) throw new Error(`Malformed WARC header line: ${line}`)
      headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
    }
    const length = Number(headers['Content-Length'])
    if (!Number.isInteger(length) || length < 0) {
      throw new Error(`Invalid WARC Content-Length: ${headers['Content-Length']}`)
    }
    const blockStart = headerEnd + 4
    const block = text.subarray(blockStart, blockStart + length)
    const trailer = text.subarray(blockStart + length, blockStart + length + 4).toString('latin1')
    if (trailer !== '\r\n\r\n') throw new Error('WARC record does not end with CRLF CRLF')
    records.push({ headers, block })
    offset = blockStart + length + 4
  }
  return records
}

function parseHttpBlock(block) {
  const headerEnd = block.indexOf('\r\n\r\n')
  if (headerEnd < 0) throw new Error('HTTP header terminator not found')
  const lines = block.subarray(0, headerEnd).toString('utf-8').split('\r\n')
  const match = /^HTTP\/1\.1 (\d{3}) /.exec(lines[0])
  if (!match) throw new Error(`Malformed HTTP status line: ${lines[0]}`)
  const headers = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  return { status: Number(match[1]), headers, body: block.subarray(headerEnd + 4) }
}

function findFiles(dir, ext) {
  const found = []
  if (!existsSync(dir)) return found
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) found.push(...findFiles(full, ext))
    else if (entry.endsWith(ext)) found.push(full)
  }
  return found
}

const failures = []
function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${name}`)
  } else {
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
    failures.push(name)
  }
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    const timer = setTimeout(() => child.kill(), 180_000)
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ status: code, stdout, stderr })
    })
  })
}

const { server, url } = await startFixtureServer(0)
let exitCode = 0

try {
  console.log(`Fixture server: ${url}`)
  console.log('Running WebScoop CLI with --js --ajax ...')
  const cli = await runCli([
    '--import',
    'tsx',
    path.join(repoRoot, 'scripts', 'cli.ts'),
    url,
    '--js',
    '--ajax',
    '--warc',
    ...(process.env.CHROMIUM_PATH ? ['--chromium-path', process.env.CHROMIUM_PATH] : []),
    ...(process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
    '-o',
    outRoot,
    '-d',
    '2',
    '--delay',
    '20',
    '--ignore-robots'
  ])

  if (cli.stdout) console.log(cli.stdout.trim())
  if (cli.stderr) console.error(cli.stderr.trim())
  check('CLI exits successfully', cli.status === 0, `status ${cli.status}`)

  const hostDir = path.join(outRoot, '127.0.0.1')
  const homeFile = path.join(hostDir, 'index.html')
  const aboutFile = path.join(hostDir, 'about', 'index.html')
  const chunkFile = path.join(hostDir, 'chunk.html')
  const viteFile = path.join(hostDir, 'vite-cycle.html')
  const pixelFile = path.join(hostDir, 'modules', 'pixel.svg')
  const homeHtml = existsSync(homeFile) ? readFileSync(homeFile, 'utf-8') : ''
  const aboutHtml = existsSync(aboutFile) ? readFileSync(aboutFile, 'utf-8') : ''
  const chunkHtml = existsSync(chunkFile) ? readFileSync(chunkFile, 'utf-8') : ''
  const viteHtml = existsSync(viteFile) ? readFileSync(viteFile, 'utf-8') : ''

  check('Home page was saved', existsSync(homeFile), homeFile)
  check('Home HTML contains React-rendered heading', homeHtml.includes('React SPA fixture — Home'))
  check(
    'Home HTML contains data loaded via fetch()',
    homeHtml.includes('Alpha Widget') && homeHtml.includes('Beta Gadget')
  )
  check(
    'Home HTML contains data loaded via XMLHttpRequest',
    homeHtml.includes('42 visits') && homeHtml.includes('7 categories')
  )
  check(
    'SPA route /about was crawled and rendered',
    aboutHtml.includes('About this React SPA fixture'),
    aboutFile
  )
    check('Home link to /about was rewritten for offline use',
    homeHtml.includes('about/index.html')
  )
  check('Home HTML contains the offline AJAX bridge', homeHtml.includes('__webscoop_ajax_bridge'))
  check(
    'Home module script was inlined for file:// use',
    homeHtml.includes('data:text/javascript;base64,') || !/<script[^>]+type=["']module["'][^>]+src=/i.test(homeHtml) && homeHtml.includes('<script type="module">'),
    homeFile
  )
  check(
    'Module graph page was saved',
    existsSync(chunkFile),
    chunkFile
  )
  check(
    'Module graph page inlines its module scripts and drops modulepreload',
    chunkHtml.includes('data:text/javascript;base64,') &&
      !/<script[^>]+type=["']module["'][^>]+src=/i.test(chunkHtml) &&
      !/rel=["']?modulepreload/i.test(chunkHtml),
    chunkFile
  )
  check(
    'Module graph page rewrites import.meta.url to local module URLs',
    chunkHtml.includes('document.URL') && !chunkHtml.includes('import.meta.url'),
    chunkFile
  )
  check('Relative module asset was saved', existsSync(pixelFile), pixelFile)
  check('Vite-style module graph page was saved', existsSync(viteFile), viteFile)
  check(
    'Vite-style module graph page inlines its module script and drops modulepreload',
    viteHtml.includes('data:text/javascript;base64,') &&
      !/<script[^>]+type=["']module["'][^>]+src=/i.test(viteHtml) &&
      !/<link[^>]+rel=["']?modulepreload/i.test(viteHtml),
    viteFile
  )
  check(
    'Vite-style module graph page adds the runtime preload guard',
    viteHtml.includes('data-webscoop-preload-guard="1"'),
    viteFile
  )

  const jsonFiles = findFiles(hostDir, '.json')
  const itemsSnapshot = jsonFiles.find((file) => readFileSync(file, 'utf-8').includes('Alpha Widget'))
  const statsSnapshot = jsonFiles.find((file) => readFileSync(file, 'utf-8').includes('"visits"'))
  check('AJAX snapshot for /api/items was saved', Boolean(itemsSnapshot), jsonFiles.join(', '))
  check('AJAX snapshot for /api/stats was saved', Boolean(statsSnapshot), jsonFiles.join(', '))

  console.log('\nChecking exported WARC archive...')
  check('WARC archive was created next to the output folder', existsSync(warcFile), warcFile)
  check('CLI reports the WARC archive path', cli.stdout.includes(warcFile))
  if (existsSync(warcFile)) {
    let warcRecords = []
    let warcError = ''
    try {
      warcRecords = parseWarcRecords(warcFile)
    } catch (err) {
      warcError = err instanceof Error ? err.message : String(err)
    }
    check('WARC archive parses as WARC 1.1', warcRecords.length > 0, warcError)

    const warcinfo = warcRecords.find((record) => record.headers['WARC-Type'] === 'warcinfo')
    check(
      'WARC has a warcinfo record from WebScoop',
      Boolean(warcinfo && warcinfo.block.toString('utf-8').includes('software: WebScoop'))
    )

    const responses = new Map()
    for (const record of warcRecords) {
      if (record.headers['WARC-Type'] !== 'response') continue
      const uri = record.headers['WARC-Target-URI']
      const list = responses.get(uri) || []
      list.push({ record, http: parseHttpBlock(record.block) })
      responses.set(uri, list)
    }
    const lastResponse = (pathname) => {
      const list = responses.get(`${url}${pathname}`) || []
      return list[list.length - 1]
    }

    const home = lastResponse('/')
    check(
      'WARC contains a response record for the home page',
      Boolean(home),
      [...responses.keys()].join(', ')
    )
    if (home) {
      const html = home.http.body.toString('utf-8')
      check(
        'WARC home page stores the rendered DOM (not the empty shell)',
        html.includes('React SPA fixture — Home') && html.includes('Alpha Widget')
      )
      check(
        'WARC home page does not contain the offline-only AJAX bridge',
        !html.includes('__webscoop_ajax_bridge')
      )
      check(
        'WARC home response has decoded headers',
        !home.http.headers['content-encoding'] &&
          (home.http.headers['content-type'] || '').includes('text/html') &&
          home.http.headers['content-length'] === String(home.http.body.length)
      )
    }

    const items = lastResponse('/api/items')
    check(
      'WARC contains the captured AJAX response for /api/items',
      Boolean(
        items &&
          items.http.status === 200 &&
          items.http.body.toString('utf-8').includes('Alpha Widget')
      ),
      [...responses.keys()].join(', ')
    )
    const statsRecord = lastResponse('/api/stats')
    check(
      'WARC contains the captured AJAX response for /api/stats',
      Boolean(statsRecord && statsRecord.http.body.toString('utf-8').includes('"visits":42'))
    )

    const vite = lastResponse('/vite-cycle.html')
    const viteWarcHtml = vite ? vite.http.body.toString('utf-8') : ''
    check(
      'WARC keeps the original Vite HTML (no inlining, no preload guard)',
      viteWarcHtml.includes('/assets/index-fixture.js') &&
        !viteWarcHtml.includes('data:text/javascript;base64') &&
        !viteWarcHtml.includes('data-webscoop-preload-guard')
    )
    const hero = lastResponse('/assets/hero.svg')
    check(
      'WARC contains module assets',
      Boolean(hero && hero.http.body.toString('utf-8').includes('data-fixture="vite-hero"'))
    )
    const lazyCss = lastResponse('/assets/lazy.css')
    check(
      'WARC contains stylesheet assets',
      Boolean(lazyCss && lazyCss.http.body.toString('utf-8').includes('vite-fixture-css'))
    )
  }

  console.log('\nChecking offline replay in the saved page...')
  const offline = await runCli([
    '--import',
    'tsx',
    path.join(repoRoot, 'tests', 'react-spa', 'offline-check.ts'),
    homeFile,
    chunkFile,
    viteFile
  ])
  if (offline.stdout) console.log(offline.stdout.trim())
  if (offline.stderr) console.error(offline.stderr.trim())
  check('Offline replay check passes', offline.status === 0, `status ${offline.status}`)

  console.log(`\nOutput directory: ${outRoot}${keepOutput ? ' (kept)' : ' (removed)'}`)
  console.log(`WARC archive: ${warcFile}${keepOutput ? ' (kept)' : ' (removed)'}`)
} finally {
  await new Promise((resolve) => server.close(resolve))
  if (!keepOutput) {
    rmSync(outRoot, { recursive: true, force: true })
    rmSync(warcFile, { force: true })
  }
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(', ')}`)
  exitCode = 1
} else {
  console.log('\nAll SPA checks passed.')
}
process.exit(exitCode)
