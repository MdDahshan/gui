import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentBinary } from '../../scripts/agent-binaries'

// Isolated process, run by tests/earlier-copy.test.ts with `bun test` and a home folder of its
// own: the Claude Code or Codex that Gui installed before it was updated itself.
//
// Gui took only the copy it's built for. After an update that needs another one, nobody on Gui's
// copy could use the agent until they had pressed Install and 160 MB were in, or at all offline.

const dir = mkdtempSync(join(tmpdir(), 'gui-earlier-copy-'))
const manifest = join(dir, 'manifest.json')
const exe = process.platform === 'win32' ? '.exe' : ''
let data = ''
let path = ''
mock.module('electron', () => ({
  app: { isPackaged: false, getPath: () => data, getAppPath: () => dir, on: () => undefined },
}))
mock.module('../../src/main/shell-env', () => ({
  getShellEnv: async () => ({ PATH: path }),
  onShellEnvArrived: () => () => undefined,
  addToPath: async () => undefined,
}))

// The copies are a real program that says its version, on Windows too: the one running this.
const program = join(dir, `program${exe}`)
copyFileSync(process.execPath, program, constants.COPYFILE_FICLONE)
const [major, minor] = Bun.version.split('.')

/** The pinned copy, as npm has it. Gui never asks it for its version. */
const pinnedFiles = join(dir, 'pinned')
mkdirSync(join(pinnedFiles, 'package'), { recursive: true })
writeFileSync(join(pinnedFiles, 'package', `cli${exe}`), 'the pinned one')
chmodSync(join(pinnedFiles, 'package', `cli${exe}`), 0o755)
const tar = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : '/usr/bin/tar'
execFileSync(tar, ['-czf', 'pinned.tgz', '-C', 'pinned', 'package'], { cwd: dir })
const archive = await Bun.file(join(dir, 'pinned.tgz')).bytes()

let offline = false
const server = createServer((request, response) => {
  if (offline) request.socket.destroy()
  else response.end(archive)
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
process.env.GUI_AGENT_REGISTRY = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
process.env.GUI_AGENT_MANIFEST = manifest
afterAll(() => {
  server.closeAllConnections()
  server.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

Object.assign(globalThis, { __GUI_AGENT_BINARIES__: {} })
type Binaries = typeof import('../../src/main/agent-binaries')
let launches = 0
/** Gui, opened again */
const launch = (): Promise<Binaries> => import(`../../src/main/agent-binaries?launch=${launches++}`)

/** What Gui is built for: the pinned version, and the oldest it runs with. */
function pin(minCliVersion = `${major}.${minor}.0`) {
  const spec: AgentBinary = {
    package: '@test/cli',
    version: '0.3.355',
    integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
    bin: `cli${exe}`,
    devDir: 'none',
    cliVersion: `${major}.${minor}.999`,
    minCliVersion,
  }
  const each = { [`${process.platform}-${process.arch}`]: spec }
  writeFileSync(manifest, JSON.stringify({ claude: each, codex: each }))
}

const { folderFor } = await import('../../src/main/node-paths')
const { agentName } = await import('../../src/shared/types')
const PINNED = folderFor('0.3.355')
let running: ChildProcess | null = null
let tests = 0
beforeEach(() => {
  data = join(dir, `data-${tests++}`)
  path = ''
  offline = false
  pin()
})
afterEach(async () => {
  await quit()
})
async function quit() {
  const child = running
  running = null
  if (!child || child.exitCode !== null) return
  const gone = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGKILL')
  await gone
}

describe.each(['claude', 'codex'] as const)('an earlier copy of %s', (id) => {
  const agents = () => join(data, 'agents', id)
  const cli = (version: string) => join(agents(), folderFor(version), 'package', `cli${exe}`)
  /** A copy Gui installed, whole or with this in place of its program */
  function copy(version: string, damaged?: string) {
    mkdirSync(join(cli(version), '..'), { recursive: true })
    if (damaged === undefined) linkSync(program, cli(version))
    else writeFileSync(cli(version), damaged, { mode: 0o755 })
  }
  /** The user's own, on their PATH */
  function ownCopy() {
    path = join(data, 'own')
    mkdirSync(path, { recursive: true })
    const own = join(path, `${id}${exe}`)
    linkSync(program, own)
    return own
  }
  const install = (gui: Binaries) =>
    gui.installAgentBinary(id, () => undefined, new AbortController().signal)
  const earlier = (version: string) => ({
    kind: 'ready',
    binary: { path: cli(version), version: Bun.version, source: 'gui' },
  })
  const pinned = () => ({ kind: 'ready', binary: { path: cli('0.3.355'), source: 'gui' } })
  const message = async (gui: Binaries) => {
    const status = await gui.agentBinary(id)
    return status.kind === 'missing' ? gui.missingMessage(id, status) : status.kind
  }

  test('works on after Gui’s update, by its own version, also offline', async () => {
    copy('0.3.319')
    offline = true
    const gui = await launch()
    // Its real version: how Gui starts Claude Code goes by it (session-meta.ts).
    expect<unknown>(await gui.agentBinary(id)).toEqual(earlier('0.3.319'))
    // A download that fails takes nothing away.
    await expect(install(gui)).rejects.toThrow()
    expect<unknown>(await gui.agentBinary(id)).toEqual(earlier('0.3.319'))
    expect(readdirSync(agents())).toEqual([folderFor('0.3.319')])
  })

  test('the newest is used, never a damaged or half-made one', async () => {
    for (const version of ['0.3.99', '0.3.319', '0.3.300']) copy(version)
    const gui = await launch()
    expect<unknown>(await gui.agentBinary(id)).toEqual(earlier('0.3.319'))
    // Newer by name: an empty program, a broken one, none, and what an install or a removal
    // that Gui was quit during left behind.
    copy('0.3.330', '')
    copy('0.3.331', 'MZ\u0000 broken')
    mkdirSync(join(agents(), folderFor('0.3.332'), 'package'), { recursive: true })
    for (const left of ['.unpack-0a1b2c', '.old-0a1b2c']) {
      mkdirSync(join(agents(), left, 'package'), { recursive: true })
      linkSync(program, join(agents(), left, 'package', `cli${exe}`))
    }
    gui.forgetBinaries()
    expect<unknown>(await gui.agentBinary(id)).toEqual(earlier('0.3.319'))
  })

  test('the user’s own comes before it', async () => {
    copy('0.3.319')
    const own = ownCopy()
    expect(await (await launch()).agentBinary(id)).toMatchObject({
      kind: 'ready',
      binary: { path: own, source: 'yours' },
    })
  })

  test('below the oldest Gui runs with, it isn’t used, and Gui says a newer one is needed', async () => {
    pin(`${major}.${minor}.900`)
    copy('0.3.319')
    const gui = await launch()
    const newer = `This version of Gui needs a newer ${agentName(id)}. Install it to keep going.`
    expect(await message(gui)).toBe(newer)
    // Also to someone whose own is too old as well.
    ownCopy()
    gui.forgetBinaries()
    expect(await message(gui)).toBe(newer)
    // Nothing runs on that one: it goes as the new one comes.
    await install(gui)
    expect(await gui.agentBinary(id)).toMatchObject(pinned())
    expect(readdirSync(agents())).toEqual([PINNED])
  })

  test('one that’s only damaged reads as not installed', async () => {
    copy('0.3.319', '')
    expect(await message(await launch())).toContain('isn’t installed yet')
  })

  test('the pinned one takes over, and it stays until nothing can run on it', async () => {
    mkdirSync(join(cli('0.3.319'), '..'), { recursive: true })
    copyFileSync(program, cli('0.3.319'), constants.COPYFILE_FICLONE)
    const gui = await launch()
    const { path: used } = await gui.requireAgentBinary(id)
    running = spawn(used, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    await install(gui)
    expect(await gui.agentBinary(id)).toMatchObject(pinned())
    // Looked for once more, as by Check again.
    gui.forgetBinaries()
    expect(await gui.agentBinary(id)).toMatchObject(pinned())
    await Bun.sleep(200)
    // The session goes on, and can start itself again for a helper.
    expect(running.exitCode).toBeNull()
    expect(execFileSync(used, ['--version']).toString()).toContain(Bun.version)

    await quit()
    const next = await launch()
    expect(await next.agentBinary(id)).toMatchObject(pinned())
    for (let i = 0; i < 100 && readdirSync(agents()).length > 1; i++) await Bun.sleep(50)
    expect(readdirSync(agents())).toEqual([PINNED])
    expect(existsSync(used)).toBe(false)
  })
})
