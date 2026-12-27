import assert from 'node:assert/strict'
import type { Act, ClaudePlan } from '../fixtures/fake-claude'
import {
  type Chat,
  cleanUp,
  end,
  history,
  noVersions,
  open,
  steps,
  times,
  until,
} from './agent-chat'
import {
  answer,
  cards,
  lines,
  mode,
  next,
  setAutoApprove,
  waiting,
  withClaude,
} from './claude-chat'

/** What "Allow" on the plan's card sends, by a click, by key and from the menu alike. */
const ALLOW = 'exit-plan-default'
const CHECKED: Partial<ClaudePlan> = { check: true }
const did = () => steps().filter((step) => /^(mode|ran|left|denied)/.test(step))
const asked = (chat: Chat) => cards(chat.turn()).map(({ title, resolved }) => [title, resolved])

try {
  // Claude goes on in its own Auto from the first action on: its check looks, and nobody is asked.
  // The card keeps the answer it showed. It stays that way in the next message.
  await withClaude(
    ['plan', 'approve', 'run:first', 'run:second'],
    async (chat) => {
      const { controller, over } = chat
      controller.send('Plan it')
      await answer(chat, 'Plan', ALLOW)
      await over()
      assert.deepEqual(did(), ['mode:plan', 'mode:auto', 'ran:first', 'ran:second'])
      assert.deepEqual(asked(chat), [['Plan', ALLOW]])
      assert.deepEqual([mode(chat), lines(chat.turn())], ['Auto', []])
      next(['run:third'], CHECKED)
      controller.send('Go on')
      await over()
      assert.deepEqual(did().slice(4), ['ran:third'])
      assert.deepEqual(asked(chat), [])

      // Ask picked by hand afterwards stays, also once there's another plan.
      setAutoApprove(chat.root, false)
      next(['run:fourth', 'plan', 'approve', 'run:fifth'], CHECKED)
      controller.send('And on')
      await answer(chat, 'fourth', 'yes')
      await answer(chat, 'Plan', ALLOW)
      await answer(chat, 'fifth', 'no')
      await over()
      assert.deepEqual(did().slice(5), [
        ...['mode:default', 'ran:fourth', 'mode:plan', 'mode:default', 'left:fifth'],
      ])
      assert.equal(mode(chat), 'Ask')
    },
    CHECKED,
  )

  // Opened again, too.
  await withClaude(
    ['says:Hello.'],
    async (first) => {
      first.controller.send('Hello')
      await first.over()
      await first.controller.dispose()
      const chat = await open(first.root, noVersions(), await history.loadHistory(first.file))
      try {
        next(['plan', 'approve', 'run:first'], CHECKED)
        chat.controller.send('Plan it')
        await answer(chat, 'Plan', ALLOW)
        await chat.over()
        assert.equal(times('resumed'), 1)
        assert.deepEqual(did(), ['mode:plan', 'mode:auto', 'ran:first'])
      } finally {
        await chat.close()
      }
    },
    CHECKED,
  )

  // "Don't allow" stays a no.
  await withClaude(
    ['plan', 'approve'],
    async (chat) => {
      chat.controller.send('Plan it')
      await until('the plan', () => waiting(chat.turn())?.title === 'Plan')
      chat.controller.respondPermission(
        chat.turn()?.id ?? '',
        waiting(chat.turn())?.id ?? '',
        'reject',
      )
      await chat.over()
      assert.deepEqual(did(), ['mode:plan', 'mode:plan'])
    },
    CHECKED,
  )

  // In Ask, also when it's picked with the plan's card open, Claude asks before each command.
  for (const late of [false, true]) {
    await withClaude(
      ['plan', 'approve', 'run:first', 'run:second'],
      async (chat) => {
        if (!late) setAutoApprove(chat.root, false)
        chat.controller.send('Plan it')
        await until('the plan', () => waiting(chat.turn())?.title === 'Plan')
        setAutoApprove(chat.root, false)
        await answer(chat, 'Plan', ALLOW)
        await answer(chat, 'first', 'yes')
        await answer(chat, 'second', 'no')
        await chat.over()
        assert.deepEqual(did().slice(-3), ['mode:default', 'ran:first', 'left:second'])
      },
      CHECKED,
    )
  }

  // Auto picked with the plan's card open in a project in Ask counts from the first action on.
  await withClaude(
    ['plan', 'approve', 'run:first'],
    async (chat) => {
      setAutoApprove(chat.root, false)
      chat.controller.send('Plan it')
      await until('the plan', () => waiting(chat.turn())?.title === 'Plan')
      setAutoApprove(chat.root, true)
      await answer(chat, 'Plan', ALLOW)
      await chat.over()
      assert.deepEqual(did().slice(-2), ['mode:auto', 'ran:first'])
      assert.deepEqual(asked(chat), [['Plan', ALLOW]])
    },
    CHECKED,
  )

  // Without its safety check it comes to asking, with the line that says why. The first command is
  // refused where that comes out only then; where it's known, each one is asked about.
  const does: Act[] = ['plan', 'approve', 'run:first', 'wait:go', 'run:second']
  await withClaude(does, async (chat) => {
    const { controller, root, turn, over } = chat
    controller.send('Plan it')
    await answer(chat, 'Plan', ALLOW)
    await until('Claude asks', () => times('mode:default') === 1)
    end('go')
    await answer(chat, 'second', 'yes')
    await over()
    assert.deepEqual(did(), [...['mode:plan', 'mode:auto', 'denied', 'mode:default', 'ran:second']])
    assert.equal(lines(turn()).length, 1)
    const other = await open(root, noVersions())
    try {
      await other.controller.setAgent('claude')
      assert.equal(mode(other), 'Ask')
      next(['plan', 'approve', 'run:first'])
      other.controller.send('Plan it')
      await answer(other, 'Plan', ALLOW)
      await answer(other, 'first', 'yes')
      await other.over()
      assert.equal(lines(other.turn()).length, 1)
      assert.deepEqual([times('denied'), times('ran:first')], [1, 1])
    } finally {
      await other.close()
    }
  })

  // A Claude with no auto mode has no check to go on with. "Allow" is what it was: Gui answers for
  // the user, as in any chat in Auto there. That goes for one that says so only when asked, too.
  for (const auto of ['none', 'refused'] as const) {
    await withClaude(
      ['plan', 'approve', 'run:first'],
      async (chat) => {
        chat.controller.send('Plan it')
        await answer(chat, 'Plan', ALLOW)
        await chat.over()
        assert.deepEqual(did().slice(-3), ['mode:plan', 'mode:default', 'ran:first'])
        assert.deepEqual(asked(chat), [['Plan', ALLOW]])
        assert.equal(mode(chat), 'Auto')
      },
      { auto },
    )
  }

  console.log('A plan allowed passed.')
} finally {
  await cleanUp()
}
process.exit(0)
