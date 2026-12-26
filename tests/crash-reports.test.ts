import { describe, expect, test } from 'bun:test'
import { scrubPaths } from '../src/main/crash-reports'
import { isBrowserNoise } from '../src/renderer/src/lib/crash-reports'

test('the browser’s ResizeObserver note isn’t a crash; errors are', () => {
  const message = 'ResizeObserver loop completed with undelivered notifications.'
  expect(isBrowserNoise({ error: null, message })).toBe(true)
  expect(isBrowserNoise({ error: null, message: 'ResizeObserver loop limit exceeded' })).toBe(true)
  expect(isBrowserNoise({ error: new Error(message), message: `Uncaught Error: ${message}` })).toBe(
    true,
  )
  expect(isBrowserNoise({ error: null, message: 'Uncaught TypeError: x is undefined' })).toBe(false)
  expect(isBrowserNoise({ error: new RangeError('offset is out of bounds'), message: '' })).toBe(
    false,
  )
})

describe('crash reports leave out whose folder a path is in', () => {
  test('a Mac home and other users’ folders', () => {
    const home = '/Users/ada'
    expect(scrubPaths('at /Users/ada/Projects/x.ts:1', home)).toBe('at ~/Projects/x.ts:1')
    expect(scrubPaths('at /Users/bob/x.ts', home)).toBe('at /Users/~/x.ts')
  })

  test('a Windows home in each way it is written', () => {
    const home = 'C:\\Users\\Ada Lovelace'
    const cases: [string, string][] = [
      ['at C:\\Users\\Ada Lovelace\\gui\\x.js:1:2', 'at ~\\gui\\x.js:1:2'],
      ['"C:\\\\Users\\\\Ada Lovelace\\\\gui"', '"~\\\\gui"'],
      ['at file:///C:/Users/Ada%20Lovelace/gui/x.js', 'at file:///~/gui/x.js'],
      ['at C:/Users/Ada Lovelace/gui/x.js', 'at ~/gui/x.js'],
      ['at c:\\users\\ada lovelace\\gui', 'at ~\\gui'],
    ]
    for (const [text, scrubbed] of cases) expect(scrubPaths(text, home)).toBe(scrubbed)
  })

  test('other Windows users’ folders, names with spaces included', () => {
    const home = 'C:\\Users\\ada'
    expect(scrubPaths('C:\\Users\\Bob Smith\\AppData\\x', home)).toBe('C:\\Users\\~\\AppData\\x')
    expect(scrubPaths('D:\\\\Users\\\\bob\\\\x', home)).toBe('D:\\\\Users\\\\~\\\\x')
    expect(scrubPaths('file:///C:/Users/Bob Smith/x', home)).toBe('file:///C:/Users/~/x')
    expect(scrubPaths('C:\\Documents and Settings\\bob\\x', home)).toBe(
      'C:\\Documents and Settings\\~\\x',
    )
    // A path whose name ends the text.
    expect(scrubPaths("open 'C:\\Users\\bob'", home)).toBe("open 'C:\\Users\\~'")
    expect(scrubPaths("C:\\Users\\Sean O'Brien\\x", home)).toBe('C:\\Users\\~\\x')
  })

  test('folders inside WSL, in each way Windows writes them', () => {
    const home = 'C:\\Users\\ada'
    const cases: [string, string][] = [
      [
        '\\\\wsl.localhost\\Ubuntu\\home\\bob\\app\\x.ts:1',
        '\\\\wsl.localhost\\Ubuntu\\home\\~\\app\\x.ts:1',
      ],
      ['\\\\wsl$\\Ubuntu-24.04\\home\\bob.smith\\x', '\\\\wsl$\\Ubuntu-24.04\\home\\~\\x'],
      ['\\\\WSL$\\UBUNTU\\HOME\\BOB\\x', '\\\\WSL$\\UBUNTU\\HOME\\~\\x'],
      ['\\\\wsl.localhost\\Ubuntu\\home\\Bob Smith\\x', '\\\\wsl.localhost\\Ubuntu\\home\\~\\x'],
      [
        '"\\\\\\\\wsl$\\\\Ubuntu\\\\home\\\\bob\\\\x"',
        '"\\\\\\\\wsl$\\\\Ubuntu\\\\home\\\\~\\\\x"',
      ],
      ['//wsl.localhost/Ubuntu/home/bob/x', '//wsl.localhost/Ubuntu/home/~/x'],
      ['\\\\wsl.localhost\\Ubuntu/home/bob/x', '\\\\wsl.localhost\\Ubuntu/home/~/x'],
      ['file://wsl.localhost/Ubuntu/home/bob/x', 'file://wsl.localhost/Ubuntu/home/~/x'],
      ['file://wsl%24/Ubuntu/home/Bob%20Smith/x', 'file://wsl%24/Ubuntu/home/~/x'],
      ['file://///wsl$/Ubuntu/home/bob/x', 'file://///wsl$/Ubuntu/home/~/x'],
      ['\\\\?\\UNC\\wsl$\\Ubuntu\\home\\bob\\x', '\\\\?\\UNC\\wsl$\\Ubuntu\\home\\~\\x'],
    ]
    for (const [text, scrubbed] of cases) expect(scrubPaths(text, home)).toBe(scrubbed)
  })

  test('a Windows folder as WSL and Git Bash write it', () => {
    const home = 'C:\\Users\\Ada Lovelace'
    const cases: [string, string][] = [
      ['/mnt/c/Users/Ada Lovelace/x', '~/x'],
      ["cwd '/mnt/c/Users/Ada Lovelace'", "cwd '~'"],
      ['/c/Users/Ada Lovelace not found', '~ not found'],
      ['/mnt/c/Users/Bob Smith/x', '/mnt/c/Users/~/x'],
      ['/mnt/c/users/ada/x', '/mnt/c/users/~/x'],
      ["/c/Users/Sean O'Brien/x", '/c/Users/~/x'],
      ['\\\\wsl$\\Ubuntu\\mnt\\c\\Users\\Ada Lovelace\\x', '\\\\wsl$\\Ubuntu\\mnt\\c\\Users\\~\\x'],
      ['/mnt/c/Users/ada is not a folder', '/mnt/c/Users/~ is not a folder'],
    ]
    for (const [text, scrubbed] of cases) expect(scrubPaths(text, home)).toBe(scrubbed)
  })

  test('Linux homes, the user’s own and others’', () => {
    const home = '/home/ada'
    const cases: [string, string][] = [
      ['at /home/ada/x.ts:1', 'at ~/x.ts:1'],
      ['at /home/bob/x.ts:1', 'at /home/~/x.ts:1'],
      ['at file:///home/bob.smith/x.ts:1', 'at file:///home/~/x.ts:1'],
      ['at /var/home/bob/x.ts:1', 'at /var/home/~/x.ts:1'],
      // Names that start as the user's own does.
      ['at /home/adam/x.ts:1', 'at /home/~/x.ts:1'],
      ['at /home/ada.lovelace/x.ts:1', 'at /home/~/x.ts:1'],
      ['in /home/ada. Then', 'in ~. Then'],
    ]
    for (const [text, scrubbed] of cases) expect(scrubPaths(text, home)).toBe(scrubbed)
    // A home that isn't in /home or /Users goes as before, whatever follows it.
    expect(scrubPaths('/srv/ada/x /srv/ada-old/x', '/srv/ada')).toBe('~/x ~-old/x')
  })

  test('the words after a path stay', () => {
    const home = 'C:\\Users\\ada'
    const cases: [string, string][] = [
      ['no folder /home/bob here', 'no folder /home/~ here'],
      ["chdir '/home/bob' failed", "chdir '/home/~' failed"],
      ['cwd (/home/bob) is gone', 'cwd (/home/~) is gone'],
      ['/home/bob, then /home/eve: no', '/home/~, then /home/~: no'],
      ['copy /home/bob to /tmp/x', 'copy /home/~ to /tmp/x'],
      ['from /home/bob to ../x or ~/x', 'from /home/~ to ../x or ~/x'],
      ['/home/bob\n    at run (src/x.js:1)', '/home/~\n    at run (src/x.js:1)'],
      ['PATH=/home/bob/bin:/home/eve:/bin', 'PATH=/home/~/bin:/home/~:/bin'],
      ['\\\\wsl$\\Ubuntu\\home\\bob not found', '\\\\wsl$\\Ubuntu\\home\\~ not found'],
      ['/home/bob/My Files/a b.ts is missing', '/home/~/My Files/a b.ts is missing'],
    ]
    for (const [text, scrubbed] of cases) expect(scrubPaths(text, home)).toBe(scrubbed)
  })

  test('a long text takes no longer than its length', () => {
    const size = 200_000
    const long = (part: string) => part.repeat(Math.ceil(size / part.length))
    const texts = [
      '\\',
      '/',
      'a',
      ' ',
      "'a",
      'C:/',
      '/home/',
      '\\home\\',
      '/home/a b',
      '/home/a ',
      '/c/Users/a ',
      '\\Users\\',
      '\\Users\\a ',
      '/Users/',
    ].flatMap((part) => [long(part), `/home/${long(part)}`, `\\Users\\${long(part)}`])
    const start = performance.now()
    for (const text of texts) scrubPaths(text, 'C:\\Users\\Ada Lovelace')
    // Tens of milliseconds; a pattern that goes back over the text takes minutes.
    expect(performance.now() - start).toBeLessThan(5000)
  })
})
