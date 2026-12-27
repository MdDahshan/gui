import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { type AddressInfo, connect, createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { listenersOf, listenersOn, loopbackBeside, type PortListener } from '../src/main/ports'
import { LSOF_WAIT_MS, lsofAnswers } from './lsof-answers'

/*
 * A Mac lets two programs have one port, one of them for every address and one for 127.0.0.1
 * only: real sockets, and the real lsof.
 */
const servers: Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

async function serve(says: string, host: string, port = 0) {
  const server = createServer((socket) => socket.end(says)).listen(port, host)
  servers.push(server)
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}

const ask = (host: string, port: number) =>
  new Promise<string>((resolve, reject) => {
    let said = ''
    connect({ host: host.replace(/^\[|\]$/g, ''), port })
      .on('data', (chunk) => {
        said += chunk
      })
      .on('end', () => resolve(said))
      .on('error', reject)
  })

const pid = process.pid

describe.skipIf(process.platform !== 'darwin')('a port two programs have', () => {
  beforeEach(lsofAnswers, LSOF_WAIT_MS)

  test.each(['127.0.0.1', '::1'])('ours for every address, theirs on %s', async (theirs) => {
    const port = await serve('ours', '::')
    await serve('theirs', theirs, port)
    const own: PortListener = { pid, host: '*', port, six: true }
    const all = (await listenersOn(port)) ?? []
    expect(all).toContainEqual(own)
    expect(await listenersOf(pid)).toContainEqual(own)
    const others = all.filter((l) => !l.six)
    expect(others).toHaveLength(1)
    expect(await ask(loopbackBeside(own, others), port)).toBe('ours')
  })

  test('ours for every IPv4 address', async () => {
    const port = await serve('ours', '0.0.0.0')
    const own: PortListener = { pid, host: '*', port }
    expect(await listenersOn(port)).toEqual([own])
  })

  test('nothing on it', async () => {
    const port = await serve('gone', '127.0.0.1')
    servers.pop()?.close()
    expect(await listenersOn(port)).toEqual([])
  })
})

// In a process of its own, as what stands in for lsof there must not reach other tests.
test.skipIf(process.platform !== 'darwin')(
  'an lsof that never answers holds nothing up: the app that was started shows',
  async () => {
    const file = join(import.meta.dirname, 'fast', 'stuck-lsof.ts')
    const result = await promisify(execFile)(process.execPath, ['test', file]).catch(
      (error: { stdout: string; stderr: string }) => error,
    )
    // The whole report, so a failure in there is shown here.
    const report = `${result.stdout}${result.stderr}`
    expect(report).toContain('\n 0 fail\n')
    expect(report).toContain('\n 2 pass\n')
  },
  40_000,
)
