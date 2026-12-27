import { afterAll, expect, mock, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as processes from '../../src/main/process'

// Isolated process, run by tests/ports-mac.test.ts: a Mac whose lsof is stuck inside the system,
// where it can't be ended, so that it never answers.

const real = { ...(await import('../../src/main/process')) }
mock.module('../../src/main/process', () => ({
  ...real,
  execFile: (file: string, ...rest: unknown[]) =>
    file === '/usr/sbin/lsof'
      ? {}
      : (real.execFile as unknown as (...all: unknown[]) => unknown)(file, ...rest),
  // Bun has no terminals.
  spawnPty: (...[file, args, { cwd }]: Parameters<typeof processes.spawnPty>) => {
    const child = spawn(file, [args].flat(), { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
    return {
      pid: child.pid,
      onData: (on: (data: string) => void) => child.stdout.on('data', (chunk) => on(String(chunk))),
      onExit: (on: (exit: { exitCode: number }) => void) =>
        child.on('close', (code) => on({ exitCode: code ?? 1 })),
    }
  },
}))
const shellEnv = { ...(await import('../../src/main/shell-env')) }
mock.module('../../src/main/shell-env', () => ({
  ...shellEnv,
  getShellEnv: async () => ({ ...process.env, SHELL: '/bin/sh' }),
}))
const { listenersOf, listenersOn } = await import('../../src/main/ports')
const { DevServer } = await import('../../src/main/dev-server')

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'gui-stuck-lsof-')))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

test.concurrent('who listens is given up on after its limit', async () => {
  expect(await Promise.all([listenersOn(1), listenersOf(process.pid)])).toEqual([null, null])
}, 5000)

test.concurrent('the app that was started shows all the same', async () => {
  const says = "console.log('Local: http://localhost:' + server.address().port + '/')"
  writeFileSync(
    join(folder, 'start.mjs'),
    `import { createServer } from 'node:http'
const server = createServer((_, response) => response.setHeader('content-type', 'text/html').end('<h1>hi</h1>'))
server.listen(0, '127.0.0.1', () => ${says})`,
  )
  const server = new DevServer(folder)
  try {
    const shown = new Promise<void>((resolve) =>
      server.on('change', (state) => state.status === 'running' && resolve()),
    )
    await server.start(`"${process.execPath}" start.mjs`)
    await shown
    expect(server.state.url).toStartWith('http://')
  } finally {
    await server.dispose()
  }
}, 20_000)
