import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync, gzipSync } from 'node:zlib'
import type { AppUpdater } from 'electron-updater'
import { retryUpdateParts } from '../src/main/partial-update'
import { resumeUpdates, type UpdateExecutor } from '../src/main/resume-update'
import { sendOnlyVersion } from '../src/main/update-headers'
import { followArmFeed } from '../src/main/windows-arm-updates'

mock.module('electron', () => ({
  app: new EventEmitter(),
  autoUpdater: new EventEmitter().setMaxListeners(0),
  net: { request: (options: object) => request({ ...options, agent: false }) },
  session: { fromPartition: () => ({}) },
}))
const { AppImageUpdater, MacUpdater, NsisUpdater } = await import('electron-updater')
// What it downloads with in Gui; not one of its exports.
const { ElectronHttpExecutor } = await import('electron-updater/out/electronHttpExecutor')

const BLOCK = 64 * 1024
const BLOCKS = 8
const FROM = '0.1.0-alpha.1'
const TO = '0.1.0-alpha.2'

const old = randomBytes(BLOCK * BLOCKS)
const next = Buffer.from(old)
randomBytes(BLOCK).copy(next, BLOCK * 3)
const sha512 = (file: Buffer) => createHash('sha512').update(file).digest('base64')

/** The list of blocks electron-builder makes for a file */
function blockList(file: Buffer) {
  const checksums = Array.from({ length: BLOCKS }, (_, at) =>
    sha512(file.subarray(at * BLOCK, (at + 1) * BLOCK)),
  )
  const sizes = checksums.map(() => BLOCK)
  return JSON.stringify({ version: '2', files: [{ name: 'file', offset: 0, checksums, sizes }] })
}

/** An AppImage has its list inside: at its end, and then how long it is. */
function withList(file: Buffer) {
  const list = deflateRawSync(blockList(file))
  const size = Buffer.alloc(4)
  size.writeUInt32BE(list.length)
  return Buffer.concat([file, list, size])
}

const arch = process.arch === 'x64' ? '' : `-${process.arch}`
/** Every kind of install that updates itself: what it asks for, and the file it has already */
const installs = {
  mac: { Updater: MacUpdater, platform: 'darwin', name: `Gui-${TO}.zip`, feed: 'alpha-mac.yml' },
  'Windows x64': {
    Updater: NsisUpdater,
    platform: 'win32',
    name: `Gui-${TO}-x64-setup.exe`,
    feed: 'alpha.yml',
  },
  'Windows ARM': {
    Updater: NsisUpdater,
    platform: 'win32',
    name: `Gui-${TO}-arm64-setup.exe`,
    feed: 'alpha-arm64.yml',
  },
  AppImage: {
    Updater: AppImageUpdater,
    platform: 'linux',
    name: `Gui-${TO}.AppImage`,
    feed: `alpha-linux${arch}.yml`,
  },
} as const
type Install = keyof typeof installs

const cleanup: (() => void)[] = []
const { APPIMAGE } = process.env
const log = console.error
beforeEach(() => {
  console.error = () => undefined
})
afterEach(() => {
  console.error = log
  for (const done of cleanup.splice(0)) done()
  if (APPIMAGE === undefined) delete process.env.APPIMAGE
  else process.env.APPIMAGE = APPIMAGE
})

/**
 * One check and its download by the real electron-updater, set up as updates.ts does: every
 * request it makes, with every header but the connection's own.
 */
async function update(install: Install, { whole = false, setUp = sendOnlyVersion } = {}) {
  const { Updater, platform, name } = installs[install]
  const inside = install === 'AppImage'
  const has = inside ? withList(old) : old
  const gets = inside ? withList(next) : next
  const home = mkdtempSync(join(tmpdir(), 'gui-headers-'))
  const asked: { path: string; headers: Record<string, unknown> }[] = []
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url ?? '', 'http://localhost')
    const { host: _host, connection: _connection, ...headers } = req.headers
    // The feed's address has the time in it, so that nothing in between answers for the server.
    const time = searchParams.get('noCache')
    searchParams.delete('noCache')
    expect(searchParams.size).toBe(0)
    if (time) expect(Math.abs(Number.parseInt(time, 32) - Date.now())).toBeLessThan(60_000)
    asked.push({ path: pathname.slice(1), headers })
    res.setHeader('connection', 'close')
    if (pathname.endsWith('.yml')) {
      const list = inside ? `\n    blockMapSize: ${gets.length - next.length - 4}` : ''
      res.end(
        `version: ${TO}\nfiles:\n  - url: ${name}\n    sha512: ${sha512(gets)}\n    size: ${gets.length}${list}\npath: ${name}\nsha512: ${sha512(gets)}\n`,
      )
    } else if (pathname.endsWith('.blockmap')) {
      res.end(gzipSync(blockList(pathname.includes(TO) ? next : old)))
    } else {
      const [, from, to] = req.headers.range?.match(/^bytes=(\d+)-(\d+)$/) ?? []
      if (!from) return void res.end(gets)
      res.writeHead(206, { 'content-range': `bytes ${from}-${to}/${gets.length}` })
      res.end(gets.subarray(Number(from), Number(to) + 1))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => {
    server.closeAllConnections()
    server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const config = join(home, 'app-update.yml')
  writeFileSync(
    config,
    `provider: generic\nurl: http://127.0.0.1:${(server.address() as AddressInfo).port}\nuseMultipleRangeRequest: false\nchannel: alpha\nupdaterCacheDirName: gui-updater\n`,
  )
  mkdirSync(join(home, 'gui-updater'))
  for (const file of ['update.zip', 'installer.exe']) {
    writeFileSync(join(home, 'gui-updater', file), has)
  }
  process.env.APPIMAGE = join(home, 'Gui.AppImage')
  writeFileSync(process.env.APPIMAGE, has)
  const updater = new Updater(undefined, {
    version: FROM,
    name: 'gui',
    isPackaged: true,
    appUpdateConfigPath: config,
    userDataPath: home,
    baseCachePath: home,
    whenReady: async () => undefined,
    relaunch: () => undefined,
    quit: () => undefined,
    onQuit: () => undefined,
  } as never)
  const httpExecutor = new ElectronHttpExecutor()
  Object.assign(updater, {
    httpExecutor,
    // Feeds are named by the system, whatever the test runs on.
    _testOnlyOptions: { platform, isUseDifferentialDownload: true },
    // Squirrel.Mac isn't there to fetch it.
    nativeUpdater: { setFeedURL: () => undefined },
  })
  updater.logger = null
  updater.autoInstallOnAppQuit = false
  updater.disableWebInstaller = true
  updater.disableDifferentialDownload = whole
  updater.on('error', () => undefined)
  resumeUpdates(httpExecutor as unknown as UpdateExecutor)
  retryUpdateParts(httpExecutor as unknown as UpdateExecutor)
  if (install === 'Windows ARM') followArmFeed(updater, FROM)
  setUp(updater, FROM)
  await (await updater.checkForUpdates())?.downloadPromise
  if (updater instanceof MacUpdater) {
    ;(updater as unknown as { closeServerIfExists(): void }).closeServerIfExists()
  }
  return {
    asked,
    updated: readFileSync(join(home, 'gui-updater/pending', name)).equals(gets),
    saved: existsSync(join(home, '.updaterId')),
  }
}

const base = {
  'user-agent': `Gui/${FROM}`,
  'accept-language': 'en-US',
  'cache-control': 'no-cache',
}

for (const install of Object.keys(installs) as Install[]) {
  const { name, feed } = installs[install]

  // All the headers, so a new one from a later electron-updater fails here: see what it says of
  // the user before adding it.
  test(`${install}: a check and a download say Gui’s version and nothing of the copy`, async () => {
    expect(await update(install, { whole: true })).toEqual({
      asked: [
        { path: feed, headers: base },
        { path: name, headers: { ...base, accept: '*/*' } },
      ],
      updated: true,
      saved: false,
    })
  })

  test(`${install}: so does a download of only what changed`, async () => {
    const { asked, updated, saved } = await update(install)
    expect({ updated, saved }).toEqual({ updated: true, saved: false })
    expect(asked[0]).toEqual({ path: feed, headers: base })
    const lists = asked.filter(({ path }) => path.endsWith('.blockmap'))
    const parts = asked.slice(1 + lists.length)
    expect(lists.length).toBe(install === 'AppImage' ? 0 : 2)
    expect(parts.length).toBeGreaterThan(0)
    for (const { headers } of lists) expect(headers).toEqual({ ...base, accept: '*/*' })
    for (const { path, headers } of parts) {
      const range = expect.stringMatching(/^bytes=\d+-\d+$/)
      expect({ path, headers }).toEqual({ path: name, headers: { ...base, accept: '*/*', range } })
    }
  })
}

test('electron-updater on its own makes a number, saves it and sends it with each check', async () => {
  // Once this fails, electron-updater has stopped, or does it another way: see what is still needed.
  const setUp = (updater: AppUpdater, version: string) => {
    updater.requestHeaders = { 'User-Agent': `Gui/${version}` }
  }
  const { asked, saved } = await update('mac', { whole: true, setUp })
  expect(asked[0].headers).toEqual({
    'user-agent': base['user-agent'],
    'cache-control': base['cache-control'],
    'x-user-staging-id': expect.stringMatching(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/),
  })
  expect(saved).toBe(true)
})

test('Gui sets electron-updater up with it, and a .deb’s check says the same', () => {
  const code = readFileSync(join(import.meta.dirname, '../src/main/updates.ts'), 'utf8')
  expect(code).toContain('sendOnlyVersion(autoUpdater, app.getVersion())')
  expect(code).toContain('headers: updateHeaders(app.getVersion())')
  expect(code).not.toMatch(/requestHeaders|User-Agent/)
})
