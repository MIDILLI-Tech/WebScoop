import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFixtureServer } from './server.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
const outRoot = mkdtempSync(path.join(tmpdir(), 'webscoop-spa-'))
const keepOutput = process.env.KEEP_OUTPUT === '1'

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
} finally {
  await new Promise((resolve) => server.close(resolve))
  if (!keepOutput) rmSync(outRoot, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(', ')}`)
  exitCode = 1
} else {
  console.log('\nAll SPA checks passed.')
}
process.exit(exitCode)
