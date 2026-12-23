import { stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { THIS_COMPUTER } from '../shared/platform'
import type { PackageManager, StartCommand, StartCommandInput } from '../shared/types'
import { isLoopback } from './loopback'
import { type DetectedProject, detectProject, realRelative, startsExpo } from './project'
import { canonical, rootStore } from './root-store'
import { mainWorktreeRoot } from './worktree'

/**
 * Start commands set in Gui, by project root: how to start a project whose app Gui can't
 * find or starts wrong (another script, another folder, a command outside package.json).
 * In Gui's data rather than the project, so a project can't set its own.
 */

/** The longest start command Gui takes: short enough for the trust prompt to show whole. */
export const MAX_START_COMMAND = 2000

const isStartCommand = (value: unknown): value is StartCommand => {
  if (!value || typeof value !== 'object') return false
  const { command, dir, url } = value as Record<string, unknown>
  return (
    typeof command === 'string' &&
    (dir === null || typeof dir === 'string') &&
    (url === null || typeof url === 'string')
  )
}

const isStartCommandEntry = (value: unknown): value is StartCommand | null =>
  value === null || isStartCommand(value)

const { load, update } = rootStore('start-commands.json', isStartCommandEntry)

export async function getStartCommand(root: string): Promise<StartCommand | null> {
  const saved = await load()
  const path = await canonical(root)
  if (Object.hasOwn(saved, path)) return saved[path] ?? null
  const main = mainWorktreeRoot(path)
  const inherited = main ? (saved[main] ?? null) : null
  if (!inherited) return null
  if (inherited.dir) {
    const dirPath = join(path, inherited.dir)
    const rel = await realRelative(path, dirPath)
    const isDir = await stat(dirPath).then(
      (info) => info.isDirectory(),
      () => false,
    )
    if (rel === null || !isDir) return null
  }
  return inherited
}

export async function listStartCommands() {
  return Object.entries(await load()).flatMap(([root, start]) => (start ? [{ root, start }] : []))
}

/** Saves `start` for the project; null goes back to what Gui detects. */
export async function saveStartCommand(root: string, start: StartCommand | null) {
  const path = await canonical(root)
  const main = start === null ? mainWorktreeRoot(path) : null
  await update((saved) => {
    const { [path]: _old, [root]: _given, ...rest } = saved
    if (start) return { ...rest, [path]: start }
    // If the main worktree has a custom command, record an explicit opt-out for this linked
    // worktree so "Use detected" doesn't immediately fall back to main's command.
    if (main && saved[main]) return { ...rest, [path]: null }
    return rest
  })
}

/**
 * Validates a folder-mode start command preview URL (must be loopback on this computer).
 * Used both when saving through Gui and before starting a server whose config was edited on disk.
 */
export function validateStartCommandUrl(raw: string): { url: string } | { error: string } {
  const trimmed = raw.trim()
  const withScheme = /^[a-z][\w+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  if (!isLoopback(withScheme)) {
    return {
      error: `The address must be on ${THIS_COMPUTER}, like http://localhost:3000. To preview a dev server on another machine, use Gui’s remote preview (gui_open_url) instead.`,
    }
  }
  return { url: new URL(withScheme).toString() }
}

/**
 * A start command as it's saved, or an error saying what's wrong with it. The folder must
 * really be in the project (a symlink on the way could lead out of it), and the address
 * must be on this Mac: the preview only shows the user's own app.
 */
export async function validateStartCommand(
  root: string,
  input: StartCommandInput,
): Promise<StartCommand> {
  const command = input.command.trim()
  if (!command) throw new Error('Enter the command that starts your app.')
  if (command.length > MAX_START_COMMAND) throw new Error('That command is too long.')
  if (/[\0\r\n]/.test(command)) throw new Error('Put the command on one line.')

  let dir: string | null = null
  const given = (input.dir ?? '')
    .trim()
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '')
  if (given && given !== '.') {
    const rel = await realRelative(root, join(root, given))
    const isDir = await stat(join(root, given)).then(
      (info) => info.isDirectory(),
      () => false,
    )
    if (rel === null || !isDir) throw new Error(`${given} isn’t a folder in this project.`)
    dir = rel ? rel.split(/[\\/]/).join(posix.sep) : null
  }

  let url: string | null = null
  const address = (input.url ?? '').trim()
  if (address) {
    const checked = validateStartCommandUrl(address)
    if ('error' in checked) throw new Error(checked.error)
    url = checked.url
  }
  return { command, dir, url }
}

/** What to run in the project: the start command set in Gui, or else what Gui detects. */
export async function resolveProject(
  root: string,
  preferredApp: string | null,
  fallback: PackageManager = 'npm',
): Promise<DetectedProject> {
  const [detected, custom] = await Promise.all([
    detectProject(root, preferredApp, fallback),
    getStartCommand(root),
  ])
  if (!custom) return detected
  return {
    project: {
      ...detected.project,
      devCommand: custom.command,
      devScript: custom.command,
      appDir: custom.dir,
      custom,
      expo: startsExpo(custom.command) ? { port: null, portArg: null } : null,
      staticSite: false,
    },
    apps: detected.apps,
    // The command says what to run: there's nothing to choose.
    choosing: false,
  }
}
