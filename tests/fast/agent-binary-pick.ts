import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { agentBinaries } from '../../scripts/agent-binaries'

// Isolated process, run by tests/agent-binary-pick.test.ts with `bun test` and a home folder of
// its own: which of the user's own Claude Code installs Gui runs, with the login shell's PATH
// stubbed and stand-in CLIs that only print a version. A run keeps the first stubs it loads.
//
// Gui took the first `claude` it found and said "too old" when that one was, even with a
// current one further along: an old global npm install left ahead of the one the user runs.

const dir = mkdtempSync(join(tmpdir(), 'gui-binary-pick-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let path = ''
mock.module('electron', () => ({
  app: { isPackaged: false, getPath: () => dir, getAppPath: () => dir, on: () => undefined },
}))
mock.module('../../src/main/shell-env', () => ({
  getShellEnv: async () => ({ PATH: path, HOME: dir }),
  onShellEnvArrived: () => () => undefined,
  addToPath: async () => undefined,
}))

// Built into Gui at build time (electron.vite.config.ts); the same manifest here.
Object.assign(globalThis, {
  __GUI_AGENT_BINARIES__: agentBinaries(join(import.meta.dirname, '../..')),
})
const { agentBinary, forgetBinaries, missingMessage } = await import(
  '../../src/main/agent-binaries'
)

/** A folder with a `claude` that prints `version`, as Claude Code's `--version` does. */
function claude(name: string, version: string) {
  const folder = join(dir, name)
  mkdirSync(folder)
  writeFileSync(join(folder, 'claude'), `#!/bin/sh\necho "${version} (Claude Code)"\n`)
  chmodSync(join(folder, 'claude'), 0o755)
  return folder
}

const old = claude('old-npm', '2.1.290')
const older = claude('older', '2.1.200')
const current = claude('current', '2.1.300')
const nextLine = claude('next-line', '2.2.0')

beforeEach(() => forgetBinaries())

// The stand-ins are POSIX scripts; on Windows Gui only looks for claude.exe.
const unixTest = test.skipIf(process.platform === 'win32')

unixTest('an old copy first on PATH: Gui runs the current one after it', async () => {
  path = [old, current].join(delimiter)
  expect(await agentBinary('claude')).toEqual({
    kind: 'ready',
    binary: { path: join(current, 'claude'), version: '2.1.300', source: 'yours' },
  })
})

unixTest('one past the line Gui supports first: Gui runs the one it supports', async () => {
  path = [nextLine, current].join(delimiter)
  expect(await agentBinary('claude')).toMatchObject({
    kind: 'ready',
    binary: { path: join(current, 'claude') },
  })
})

unixTest('the first one, when it already works, is still the one', async () => {
  path = [current, old].join(delimiter)
  expect(await agentBinary('claude')).toMatchObject({
    kind: 'ready',
    binary: { path: join(current, 'claude') },
  })
})

// Gui also looks where installers put Claude Code; a real one there would be found instead.
// The wrapper's empty home folder hides those under home, not /opt/homebrew/bin or
// /usr/local/bin (Homebrew's): the wrapper allows this skip only for a Claude Code there.
const elsewhere = ['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin']
  .map((folder) => join(homedir(), folder))
  .concat('/opt/homebrew/bin', '/usr/local/bin')
  .some((folder) => existsSync(join(folder, 'claude')))

test.skipIf(process.platform === 'win32' || elsewhere)(
  'none it can run: too old, naming the first one, as before',
  async () => {
    path = [old, older].join(delimiter)
    expect(await agentBinary('claude')).toMatchObject({
      kind: 'missing',
      found: { path: join(old, 'claude'), version: '2.1.290' },
      mismatch: 'older',
    })
  },
)

// Gui was updated and needs a newer copy than the one it installed. It said that Claude Code
// "isn't installed yet" to someone who had been using it the day before.
test.skipIf(process.platform === 'win32' || elsewhere)(
  'a copy from before Gui was updated: says that it needs a newer one',
  async () => {
    path = old
    const message = async () => {
      forgetBinaries()
      const status = await agentBinary('claude')
      return status.kind === 'missing' ? missingMessage('claude', status) : status.kind
    }
    expect(await message()).toContain('Claude Code 2.1.290 is too old for Gui.')
    const copies = join(dir, 'agents', 'claude')
    mkdirSync(join(copies, '.unpack-0a1b2c'), { recursive: true })
    expect(await message()).toContain('Claude Code 2.1.290 is too old for Gui.')
    mkdirSync(join(copies, '0.3.319', 'package'), { recursive: true })
    const newer = 'This version of Gui needs a newer Claude Code. Install it to keep going.'
    expect(await message()).toBe(newer)
    path = ''
    expect(await message()).toBe(newer)
    // One of their own that Gui can use is used, as always.
    path = current
    expect(await message()).toBe('ready')
  },
)
