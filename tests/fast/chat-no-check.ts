import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { TurnItem } from '../../src/shared/types'
import { type Act, type ClaudePlan, warningText } from '../fixtures/fake-claude'
import {
  type Chat,
  cleanUp,
  copied,
  end,
  history,
  noVersions,
  open,
  planFile,
  replan,
  scene,
  steps,
  times,
  until,
  userData,
} from './agent-chat'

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
const { isAutoApprove, setAutoApprove } = await import('../../src/main/auto-approve')
const health = agentHealth as unknown as { set: (id: string, patch: object) => void }
health.set('claude', { status: 'ready' })

const LINE = 'Claude’s safety check isn’t available here, so this chat asks before each command.'

type Turn = { items: TurnItem[] } | undefined
const lines = (turn: Turn) =>
  (turn?.items ?? []).flatMap((item) => (item.kind === 'notice' ? [item.text] : []))
const cards = (turn: Turn) =>
  (turn?.items ?? []).flatMap((item) => (item.kind === 'permission' ? [item] : []))
const waiting = (turn: Turn) => cards(turn).find((card) => card.resolved === null)
const mode = ({ meta }: Chat) => (meta().autoApprove ? 'Auto' : 'Ask')
const texts = (turn: Turn) =>
  (turn?.items ?? []).flatMap((item) => (item.kind === 'text' ? [item.text] : []))
/** What Claude does with the next message. */
const next = (does: Act[], more: Partial<ClaudePlan> = {}) =>
  replan({ does, ...more } as ClaudePlan as never)
/** Waits for the card asking about `title`, and answers it. */
async function answer(chat: Chat, title: string, option: string) {
  await until(`asked about ${title}`, () => waiting(chat.turn())?.title === title)
  chat.controller.respondPermission(chat.turn()?.id ?? '', waiting(chat.turn())?.id ?? '', option)
}
/** A chat with Claude in a project in Auto, as every project is to start with. */
const withClaude = (does: Act[], act: (chat: Chat) => Promise<void>, more?: Partial<ClaudePlan>) =>
  scene({ does, ...more } as ClaudePlan as never, async (chat) => {
    setAutoApprove(chat.root, true)
    await chat.controller.setAgent('claude')
    assert.equal(mode(chat), 'Auto')
    await act(chat)
  })
/** Its first message, up to where the chat went over to Ask. */
async function refused(chat: Chat, said = 1) {
  chat.controller.send('Build it')
  await until('Claude asks from now on', () => steps().includes('mode:default'))
  assert.equal(mode(chat), 'Ask')
  assert.deepEqual(lines(chat.turn()), Array(said).fill(LINE))
}

try {
  // Within the same reply its questions reach the user, whose yes and no hold; one line says why,
  // however much was refused. The project stays in Auto, and so do its other agents.
  await withClaude(
    ['run:build', 'run:install', 'wait:go', 'run:test', 'run:deploy'],
    async (chat) => {
      const { controller, root, turn, over } = chat
      await refused(chat)
      await until('both were refused', () => times('denied') === 2)
      assert.equal(isAutoApprove(root), true)
      assert.equal(isAutoApprove(root, 'codex'), true)
      const other = await open(`${root}-other`, noVersions())
      assert.equal(mode(other), 'Auto')
      await other.close()
      end('go')
      await answer(chat, 'test', 'yes')
      await until('the next question', () => waiting(turn())?.title === 'deploy')
      assert.deepEqual(
        steps().filter((step) => /^(ran|left):/.test(step)),
        ['ran:test'],
      )
      await answer(chat, 'deploy', 'no')
      await over()
      assert.equal(turn()?.items.length, 3)
      assert.deepEqual(lines(turn()), [LINE])
      assert.equal(turn()?.items[0].kind, 'notice')
      assert.ok(steps().includes('left:deploy'))

      // The next message is asked about too, without the line.
      next(['run:again'])
      controller.send('Again')
      await answer(chat, 'again', 'yes')
      await over()
      assert.deepEqual(lines(turn()), [])
      assert.deepEqual([times('mode:default'), times('start')], [1, 1])

      // A new chat with Claude in this project starts in Ask, and says why once.
      const second = await open(root, noVersions())
      try {
        assert.equal(mode(second), 'Auto')
        await second.controller.setAgent('claude')
        assert.equal(mode(second), 'Ask')
        for (const said of [[LINE], []]) {
          second.controller.send('Build it')
          await answer(second, 'again', 'yes')
          await second.over()
          assert.deepEqual(lines(second.turn()), said)
        }
        assert.equal(times('denied'), 2)

        // Auto picked again, with the check back: Claude's own Auto, and no question.
        setAutoApprove(root, true)
        assert.deepEqual([mode(chat), mode(second)], ['Auto', 'Auto'])
        next(['run:last'], { check: true })
        second.controller.send('Build it')
        await second.over()
        assert.ok(steps().includes('ran:last'))
        assert.deepEqual(
          [mode(second), cards(second.turn()), lines(second.turn())],
          ['Auto', [], []],
        )
      } finally {
        await second.close()
      }
    },
  )

  // Without its check, Claude ends a turn after ten refusals in a row: it no longer gets there.
  await withClaude(['run:0', 'wait:go', ...Array(12).fill('run:more')], async (chat) => {
    await refused(chat)
    end('go')
    for (let i = 1; i <= 12; i++) {
      await until('another question', () => cards(chat.turn()).length === i)
      await answer(chat, 'more', 'yes')
    }
    await chat.over()
    assert.equal(chat.turn()?.status, 'done')
    assert.equal(times('ran:more'), 12)
  })

  // Auto picked again with the check still missing: Ask again, and the line again. A card that
  // was open waits for the user, as nothing has looked at what it asks.
  await withClaude(
    ['run:build', 'wait:go', 'run:test', 'run:deploy', 'wait:more', 'run:last'],
    async (chat) => {
      const { root, turn, over } = chat
      await refused(chat)
      end('go')
      await until('the question', () => waiting(turn())?.title === 'test')
      setAutoApprove(root, true)
      assert.equal(mode(chat), 'Auto')
      await until('Claude is in its Auto', () => steps().includes('mode:auto'))
      assert.equal(waiting(turn())?.title, 'test')
      assert.equal(times('ran:test'), 0)
      await answer(chat, 'test', 'yes')
      await until('Ask once more', () => times('mode:default') === 2)
      assert.equal(mode(chat), 'Ask')
      end('more')
      await answer(chat, 'last', 'yes')
      await over()
      assert.deepEqual(lines(turn()), [LINE, LINE])
      assert.deepEqual(
        steps().filter((step) => step.startsWith('mode:')),
        ['mode:default', 'mode:auto', 'mode:default'],
      )
    },
  )

  // Claude's own warning that nobody can be asked isn't shown where the line says who is, not even
  // for the moment before the refusal, nor in what's kept or copied. The rest of what Claude says
  // is, word for word.
  for (const warning of ['slow', 'overtaken'] as const) {
    await withClaude(
      ['says:I build ', 'warns:other', 'says:it.', 'run:build', 'says:I could not.'],
      async (chat) => {
        const { controller, file, turn, over } = chat
        const seen: string[] = []
        controller.on('turn', () => seen.push(...texts(turn())))
        controller.send('Build it')
        if (warning === 'slow') {
          await until('Claude warned', () => steps().includes('warned'))
          await sleep(100)
          end('hear')
        }
        await over()
        const said = `I build ${warningText('other')}it.I could not.`
        assert.deepEqual([texts(turn()).join(''), lines(turn())], [said, [LINE]])
        controller.copyReply(turn()?.id ?? '')
        await controller.dispose()
        const kept = await history.loadHistory(file)
        assert.ok(copied.at(-1)?.startsWith('I build '))
        for (const text of [...seen, String(copied.at(-1)), JSON.stringify(kept)])
          assert.ok(!text.includes('Nobody can be asked'), text)
      },
      { warning },
    )
  }

  // It's shown, in its place, where the line isn't: in a project that was put in Ask, with no refusal
  // after it, and from a Claude Code that has no mark for it.
  await withClaude(['says:Hello.'], async (chat) => {
    const { controller, root, turn, over } = chat
    const said = () => turn()?.items.map((item) => ('text' in item ? item.text : item.kind))
    controller.send('Hello')
    await over()
    setAutoApprove(root, false)
    next(['plan', 'says:I build it.', 'run:build', 'says:I could not.'])
    controller.send('Plan it')
    await over()
    assert.deepEqual(said(), [`I build it.${warningText('noCheck')}I could not.`])
    next(['warns:noCheck', 'says:Now.', 'approve', 'warns:noCheck', 'run:build', 'warns:noCheck'], {
      check: true,
    })
    controller.send('Build it')
    await answer(chat, 'Plan', 'default')
    await until('the question', () => waiting(turn())?.title === 'build')
    const warned = warningText('noCheck')
    assert.deepEqual(said(), [`${warned}Now.`, 'permission', warned, 'permission'])
    await answer(chat, 'build', 'yes')
    await over()
    assert.deepEqual(said()?.slice(4), [warned])
  })
  await withClaude(
    ['run:build'],
    async ({ controller, turn, over }) => {
      controller.send('Build it')
      await over()
      assert.deepEqual([texts(turn()), lines(turn())], [[warningText('noCheck')], [LINE]])
    },
    { warning: 'unmarked' },
  )
  // So is what it says as it gives up.
  await withClaude(['plan', ...Array(12).fill('run:build')], async ({ controller, turn, over }) => {
    controller.send('Plan it')
    await over()
    assert.equal(turn()?.status, 'error')
    assert.deepEqual([texts(turn()), lines(turn())], [[warningText('stopped')], [LINE]])
  })

  // Another refusal changes nothing: a rule, the check's own no, an outage, other words.
  await withClaude(
    ['denied:rule', 'denied:check', 'denied:outage', 'denied:other', 'run:build'],
    async (chat) => {
      chat.controller.send('Build it')
      await chat.over()
      assert.equal(times('denied'), 4)
      assert.ok(steps().includes('ran:build'))
      assert.deepEqual([mode(chat), lines(chat.turn())], ['Auto', []])
      assert.ok(!steps().some((step) => step.startsWith('mode:')))
    },
    { check: true },
  )

  // Stop while Claude's mode changes. The message that waited stays, and is asked about once sent.
  await withClaude(
    ['run:build', 'wait:go'],
    async (chat) => {
      const { controller, turn, meta, over } = chat
      controller.send('Build it')
      await until('the mode is on its way', () => steps().includes('asked'))
      controller.send('And test it')
      assert.equal(meta().queue.length, 1)
      await controller.cancel()
      await over()
      assert.equal(turn()?.status, 'cancelled')
      assert.deepEqual([mode(chat), meta().queue.length], ['Ask', 1])
      next(['run:test'])
      end('more')
      controller.sendQueuedNow()
      await answer(chat, 'test', 'yes')
      await over()
      assert.equal(turn()?.prompt, 'And test it')
      assert.deepEqual([turn()?.status, lines(turn())], ['done', []])
    },
    { slow: true },
  )

  // A message that waits goes out as the reply ends, and is asked about.
  await withClaude(['run:build', 'wait:go'], async (chat) => {
    const { controller, turn, over } = chat
    await refused(chat)
    controller.send('And test it')
    next(['run:test'])
    end('go')
    await answer(chat, 'test', 'yes')
    await over()
    assert.deepEqual([turn()?.prompt, turn()?.status], ['And test it', 'done'])
  })

  // While Claude plans it's refused to the end of that reply. The next message has it take up the
  // conversation again, planning still, and ask, however often. A plan approved into its own Auto
  // comes to the same: Claude asks.
  await withClaude(['plan', 'run:build', 'run:build'], async (chat) => {
    const { controller, turn, over } = chat
    const starts = () => steps().filter((step) => /^(start|resumed|mode:.*)$/.test(step))
    controller.send('Plan it')
    await over()
    assert.deepEqual([mode(chat), lines(turn()), times('denied')], ['Ask', [LINE], 2])
    assert.deepEqual(starts(), ['start', 'mode:plan'])
    next(Array(12).fill('run:more'))
    controller.send('Go on')
    for (let i = 1; i <= 12; i++) {
      await until('another question', () => cards(turn()).length === i)
      await answer(chat, 'more', 'yes')
    }
    await over()
    const once = ['start', 'mode:plan', 'start', 'resumed', 'mode:plan']
    assert.deepEqual([turn()?.status, lines(turn()), starts()], ['done', [], once])
    next(['approve', 'run:build', 'wait:go', 'run:test'])
    controller.send('Build it')
    await until('the plan', () => waiting(turn())?.title === 'Plan')
    assert.deepEqual(starts(), once)
    await answer(chat, 'Plan', 'auto')
    await until('Claude asks', () => steps().includes('mode:default'))
    end('go')
    await answer(chat, 'test', 'yes')
    await over()
    assert.deepEqual([mode(chat), lines(turn())], ['Ask', []])
  })

  // A chat that starts without the check asks while Claude plans too, however often. With Auto picked
  // again meanwhile, what it asks still waits for the user: nothing else has looked at it.
  await withClaude(['run:build'], async (first) => {
    await refused(first)
    await first.over()
    const { root } = first
    const chat = await open(root, noVersions())
    try {
      const { controller, turn, over } = chat
      await controller.setAgent('claude')
      next(['plan', ...Array(12).fill('run:more'), 'wait:go', 'run:last', 'approve', 'run:build'])
      controller.send('Plan it')
      for (let i = 1; i <= 12; i++) {
        await until('another question', () => cards(turn()).length === i)
        await answer(chat, 'more', 'yes')
      }
      await until('all twelve ran', () => times('ran:more') === 12)
      assert.equal(times('denied'), 1)
      setAutoApprove(root, true)
      assert.equal(mode(chat), 'Auto')
      end('go')
      await answer(chat, 'last', 'no')
      await answer(chat, 'Plan', 'auto')
      await over()
      assert.deepEqual([turn()?.status, mode(chat)], ['done', 'Ask'])
      assert.deepEqual(lines(turn()), [LINE, LINE])
      assert.ok(steps().includes('left:last'))
    } finally {
      await chat.close()
    }
  })

  // In Ask what Claude runs while it plans is asked about with its check there too, also when Ask is
  // picked after the agent started for a message still being typed.
  for (const typed of [false, true]) {
    const does: Act[] = ['plan', 'run:build', 'run:deploy']
    await withClaude(
      does,
      async (chat) => {
        const { controller, root, turn, over } = chat
        if (typed) {
          controller.draftTyped()
          await until('Claude is there', () => chat.meta().status === 'ready')
        }
        setAutoApprove(root, false)
        controller.send('Plan it')
        await answer(chat, 'build', 'yes')
        await answer(chat, 'deploy', 'no')
        await over()
        assert.deepEqual([mode(chat), turn()?.status, lines(turn())], ['Ask', 'done', []])
        assert.deepEqual([times('ran:build'), times('left:deploy')], [1, 1])
        assert.equal(times('start'), typed ? 2 : 1)
      },
      { check: true },
    )
  }

  console.log('Without Claude’s safety check passed.')
} finally {
  await cleanUp()
}
process.exit(0)
