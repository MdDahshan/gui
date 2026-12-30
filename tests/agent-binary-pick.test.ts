import { afterAll, expect, test } from 'bun:test'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

// The cases are in tests/fast/agent-binary-pick.ts, a test file of its own: to read them one
// by one, `bun test ./tests/fast/agent-binary-pick.ts`. Its home folder is an empty one, so a
// Claude Code installed on this computer isn't found in place of its stand-ins.
const home = mkdtempSync(join(tmpdir(), 'gui-binary-pick-home-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))

// Gui also looks in /opt/homebrew/bin and /usr/local/bin, outside any home folder. With a
// Claude Code there (Homebrew puts it there), the two cases in which it finds none it can run are
// skipped: the only skips allowed, and only then.
const systemClaude = ['/opt/homebrew/bin', '/usr/local/bin'].some((folder) =>
  existsSync(join(folder, 'claude')),
)

test('Gui runs a Claude Code of the user’s it supports, with isolated stubs', async () => {
  const file = join(import.meta.dirname, 'fast', 'agent-binary-pick.ts')
  const env = { ...process.env, HOME: home, USERPROFILE: home }
  const result = await promisify(execFile)(process.execPath, ['test', file], { env }).catch(
    (error: { stdout: string; stderr: string }) => error,
  )
  // The whole report, so a failure in there is shown here.
  const report = `${result.stdout}${result.stderr}`
  expect(report).toContain('\n 0 fail\n')
  expect(report).toMatch(/\n \d+ pass\n/)
  if (process.platform !== 'win32') {
    if (systemClaude) expect(report).toContain('\n 2 skip\n')
    else expect(report).not.toContain(' skip\n')
  }
}, 20_000)
