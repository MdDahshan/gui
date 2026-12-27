// A chat with Claude: see agent-chat.ts, which has to come before anything of src/ here too.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TurnItem } from '../../src/shared/types'
import type { Act, ClaudePlan } from '../fixtures/fake-claude'
import { type Chat, planFile, replan, scene, until, userData } from './agent-chat'

// Claude is fixtures/fake-claude.ts here, with the modes and settings of the real one.
const standIns = join(userData, 'stand-ins.json')
writeFileSync(
  standIns,
  JSON.stringify({
    claude: {
      command: process.execPath,
      args: [join(import.meta.dirname, '..', 'fixtures', 'fake-claude.ts')],
      env: { FAKE_LOG: join(userData, 'log'), FAKE_PLAN: planFile },
    },
  }),
)
process.env.GUI_AGENT_STAND_INS = standIns
const { agentHealth } = await import('../../src/main/agent-status')
export const { isAutoApprove, setAutoApprove } = await import('../../src/main/auto-approve')
const health = agentHealth as unknown as { set: (id: string, patch: object) => void }
health.set('claude', { status: 'ready' })

type Turn = { items: TurnItem[] } | undefined
export const lines = (turn: Turn) =>
  (turn?.items ?? []).flatMap((item) => (item.kind === 'notice' ? [item.text] : []))
export const cards = (turn: Turn) =>
  (turn?.items ?? []).flatMap((item) => (item.kind === 'permission' ? [item] : []))
export const waiting = (turn: Turn) => cards(turn).find((card) => card.resolved === null)
export const mode = ({ meta }: Chat) => (meta().autoApprove ? 'Auto' : 'Ask')
export const texts = (turn: Turn) =>
  (turn?.items ?? []).flatMap((item) => (item.kind === 'text' ? [item.text] : []))
/** What Claude does with the next message. */
export const next = (does: Act[], more: Partial<ClaudePlan> = {}) =>
  replan({ does, ...more } as ClaudePlan as never)
/** Waits for the card asking about `title`, and answers it. */
export async function answer(chat: Chat, title: string, option: string) {
  await until(`asked about ${title}`, () => waiting(chat.turn())?.title === title)
  chat.controller.respondPermission(chat.turn()?.id ?? '', waiting(chat.turn())?.id ?? '', option)
}
/** A chat with Claude in a project in Auto, as every project is to start with. */
export const withClaude = (
  does: Act[],
  act: (chat: Chat) => Promise<void>,
  more?: Partial<ClaudePlan>,
) =>
  scene({ does, ...more } as ClaudePlan as never, async (chat) => {
    setAutoApprove(chat.root, true)
    await chat.controller.setAgent('claude')
    assert.equal(mode(chat), 'Auto')
    await act(chat)
  })
