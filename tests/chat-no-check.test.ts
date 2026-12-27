import { expect, test } from 'bun:test'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

test('a chat asks where Claude’s own safety check doesn’t run', async () => {
  const result = await promisify(execFile)(process.execPath, [
    join(import.meta.dirname, 'fast', 'chat-no-check.ts'),
  ])
  expect(result.stdout).toContain('Without Claude’s safety check passed.')
  expect(result.stderr).toBe('')
  for (const left of result.stdout.match(/^Left behind: .*/gm) ?? []) console.warn(left)
}, 120_000)
