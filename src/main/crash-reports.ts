import { homedir } from 'node:os'
import { app, autoUpdater, net, powerMonitor } from 'electron'
import { officialBuild } from './official-build'
import { getPrefs } from './prefs'

/**
 * Crash reports: when Gui itself fails (an uncaught error in main, a window that can't draw,
 * a renderer or helper process that crashes), installed copies send what failed and where to
 * usegui.com/crash. Only Gui's own errors: never the user's code, files, chats, or the pages
 * they preview. Settings → Account turns them off. The privacy page says what is sent.
 */

const ENDPOINT = 'https://usegui.com/crash'
/** A loop that throws doesn't send a report per turn. */
const MAX_PER_SESSION = 20
const MAX_MESSAGE = 500
const MAX_STACK = 4000

export type CrashKind = 'main' | 'rejection' | 'renderer' | 'window' | 'process'

export interface CrashReport {
  kind: CrashKind
  message: string
  stack?: string
}

const sent = new Set<string>()

let ending = false

/** Gui is quitting, or the system is ending it (logging out, restarting, installing an update). */
export function appEnding() {
  return ending
}

/**
 * Once the app is ready. While Gui ends, its pages go away and late requests find no window:
 * that isn't a renderer or a window failing, so neither is reported from then on.
 */
export function watchAppEnding() {
  const end = () => {
    ending = true
  }
  app.on('before-quit', end)
  app.on('will-quit', end)
  powerMonitor.on('shutdown', end)
  autoUpdater.on('before-quit-for-update', end)
}

/** Paths name the user (/Users/name/…); the folder is replaced by ~. */
function scrub(text: string, max: number) {
  return scrubPaths(text, homedir()).slice(0, max)
}

/** A user name in a Windows path: up to a separator, or a character no file name has. */
const WINDOWS_NAME = '[^\\\\/\\r\\n"\'<>|:*?]+'

/**
 * A user name that may have spaces, in a path other words can follow (`/home/ada not found`):
 * up to a separator if one ends it (`Ada O'Brien/x`), else one word. Without the characters no
 * user name has, and no longer than any name is, so words up to a later path aren't taken for one.
 */
const NOT_IN_NAME = '\\\\/\\r\\n\\t"\'<>|:*?;,=()\\[\\]'
const NAME_IN_PATH = `(?:[^${NOT_IN_NAME}]|'(?=\\w)){0,63}[^${NOT_IN_NAME}\\s.~](?=[\\\\/])`
const NAME = `(?:${NAME_IN_PATH}|[^${NOT_IN_NAME}\\s]+)`

/** Where the user's home folder ends, and not a longer name (`/home/ada` in `/home/adam`). */
const HOME_ENDS = '(?!\\.?[\\p{L}\\p{N}_%-])'

/** The user's home folder as texts have it, as patterns; a Windows one in any case. */
function homePatterns(home: string) {
  const forward = home.replaceAll('\\', '/')
  const windows = /^[A-Za-z]:\\/.test(home)
  const written = windows
    ? [
        home,
        home.replaceAll('\\', '\\\\'),
        forward,
        encodeURI(forward),
        forward.replace(/^(.):/, '/mnt/$1'),
        forward.replace(/^(.):/, '/$1'),
      ]
    : [home]
  return {
    written: written.map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    flags: windows ? 'giu' : 'gu',
  }
}

/**
 * `text` with the user's home folder replaced by ~, and the name in any other user's folder
 * (/Users/name, /home/name, C:\Users\name) too. A Windows home appears as `C:\Users\name`,
 * escaped (`C:\\Users\\name`), with slashes (`C:/Users/name`, as in file URLs), as WSL and Git
 * Bash have it (`/mnt/c/Users/name`, `/c/Users/name`) and in any case; Windows user names may
 * have spaces. A folder inside WSL is `\\wsl.localhost\Ubuntu\home\name` or
 * `\\wsl$\Ubuntu\home\name` on Windows, written in as many ways.
 */
export function scrubPaths(text: string, home: string) {
  const { written, flags } = homePatterns(home)
  const hideHome = (from: string, ends: string) =>
    written.reduce((out, path) => out.replace(new RegExp(path + ends, flags), '~'), from)
  const others = hideHome(text, HOME_ENDS)
    .replace(
      new RegExp(
        `(\\\\(?:Users|Documents and Settings)\\\\+)(?:${NAME_IN_PATH}|${WINDOWS_NAME})`,
        'gi',
      ),
      '$1~',
    )
    .replace(
      new RegExp(
        `([A-Za-z]:/+(?:Users|Documents and Settings)/)(?:${NAME_IN_PATH}|${WINDOWS_NAME})`,
        'gi',
      ),
      '$1~',
    )
    .replace(new RegExp(`([\\\\/]home[\\\\/]+|/[a-z]/Users/)${NAME}`, 'gi'), '$1~')
    .replace(/\/Users\/[^/\s]+/g, '/Users/~')
  // A home elsewhere (/srv/ada), where a longer name is in none of those folders.
  return hideHome(others, '')
}

export function errorReport(kind: CrashKind, error: unknown): CrashReport {
  if (error instanceof Error) return { kind, message: error.message, stack: error.stack }
  return { kind, message: String(error) }
}

export function sendCrashReport(report: CrashReport) {
  if (!officialBuild || !getPrefs().crashReports) return
  if (ending && (report.kind === 'renderer' || report.kind === 'window')) return
  const message = scrub(report.message || 'No message', MAX_MESSAGE)
  const stack = report.stack ? scrub(report.stack, MAX_STACK) : null
  // The same failure once per session: the first line of its stack says where.
  const key = `${report.kind}\n${message}\n${stack?.split('\n')[1] ?? ''}`
  if (sent.has(key) || sent.size >= MAX_PER_SESSION) return
  sent.add(key)
  const body = JSON.stringify({
    kind: report.kind,
    message,
    stack,
    version: app.getVersion(),
    os: process.getSystemVersion(),
    arch: process.arch,
  })
  net
    .fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(10_000),
    })
    .catch(() => undefined)
}
