import { BlockList, isIP } from 'node:net'
import { THIS_COMPUTER } from '../shared/platform'
import { isLoopback } from './loopback'

/**
 * Names on this computer for the user's own app. Laravel Herd, Valet, DDEV and people's own hosts
 * entries give a project an address such as https://myapp.test, served here by a proxy Gui didn't
 * start. Gui asks once per address, on the window's own card, and keeps the answer for that
 * project (name-answers.ts). A yes counts for the exact name, over http and https on any port, and
 * only while the name leads to this computer (name-guard.ts sees to that for every request).
 */

/** What the user said of a name: it's their own app, or an outside website like any other. */
export type NameAnswer = 'own' | 'website'

/** The names the user said are this project's own app; hosts as `URL.hostname` has them. */
export type OwnNames = Pick<ReadonlySet<string>, 'has'>

/** One host name: letters, digits, hyphens and underscores, with a letter in its last part. */
const NAME =
  /^(?:[a-z\d_](?:[a-z\d_-]{0,61}[a-z\d_])?\.)*(?=[^.]*[a-z])[a-z\d_](?:[a-z\d_-]{0,61}[a-z\d_])?$/

/**
 * The name in an http(s) address that Gui could ask about; null for one that's this computer's
 * already (`localhost`), a number, or an address with a user name in it.
 */
export function nameIn(url: string | null | undefined): string | null {
  if (!url || isLoopback(url)) return null
  try {
    const { protocol, hostname, username, password } = new URL(url)
    if (!/^https?:$/.test(protocol) || username || password) return null
    return hostname.length <= 253 && NAME.test(hostname) ? hostname : null
  } catch {
    return null
  }
}

export function isOwnName(url: string | null | undefined, names: OwnNames | undefined): boolean {
  const name = names ? nameIn(url) : null
  return name !== null && names?.has(name) === true
}

const LOOPBACK = new BlockList()
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK.addAddress('::1', 'ipv6')

/** `address` (an IP address, in brackets or not) is this computer itself. */
export function isLoopbackAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '')
  const family = isIP(ip)
  return family !== 0 && LOOPBACK.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}

/** How names are looked up: the preview's own session, so its pages get the same answer. */
export interface NameLookUp {
  /** Every address a name leads to; none, or a rejection, when it isn't found */
  addresses(name: string): Promise<string[]>
  /** The proxy a page there would go through, as Chromium says it: `DIRECT` for none */
  proxy(url: string): Promise<string>
}

/** Where a name leads right now. `address`: where on this computer. */
export type NameLeads =
  | { to: 'here'; address: string }
  | { to: 'elsewhere' | 'proxy' | 'nowhere'; address: null }

/**
 * Where `url`'s name leads right now, a web socket's too. Here only if every address it has is
 * loopback, and nothing stands between: a proxy looks names up itself, so what it would open can't
 * be told. It's asked for with the address as it is, as a socket may go through one a page doesn't.
 */
export async function whereLeads(url: string, lookUp: NameLookUp): Promise<NameLeads> {
  const name = nameIn(url.replace(/^ws/i, 'http'))
  if (!name) return { to: 'elsewhere', address: null }
  const [found, proxy] = await Promise.all([
    lookUp.addresses(name).catch((): string[] => []),
    lookUp.proxy(url).catch(() => ''),
  ])
  if (proxy.trim() !== 'DIRECT') return { to: 'proxy', address: null }
  const [first] = found
  if (first === undefined) return { to: 'nowhere', address: null }
  if (!found.every(isLoopbackAddress)) return { to: 'elsewhere', address: null }
  return { to: 'here', address: first }
}

/** Why an address can't be the user's own app, for the user; '' when it can. */
export function nameRefusal(url: string, { to }: Pick<NameLeads, 'to'>): string {
  const name = nameIn(url) ?? url
  switch (to) {
    case 'here':
      return ''
    case 'nowhere':
      return `Couldn’t find ${name}. Check the address, and that the tool behind it (such as Herd or DDEV) is running.`
    case 'proxy':
      return `This address goes through a proxy, so Gui can’t tell whether ${name} is on ${THIS_COMPUTER}. Leave ${name} out of the proxy in your network settings.`
    case 'elsewhere':
      return `The address must be on ${THIS_COMPUTER}, like http://localhost:3000. ${name} leads somewhere else.`
  }
}
