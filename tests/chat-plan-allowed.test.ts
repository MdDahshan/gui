import { expect, test } from 'bun:test'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

test('in Auto, Claude carries out a plan the user allowed with its safety check on', async () => {
  const result = await promisify(execFile)(process.execPath, [
    join(import.meta.dirname, 'fast', 'chat-plan-allowed.ts'),
  ])
  expect(result.stdout).toContain('A plan allowed passed.')
  expect(result.stderr).toBe('')
  for (const left of result.stdout.match(/^Left behind: .*/gm) ?? []) console.warn(left)
}, 120_000)
