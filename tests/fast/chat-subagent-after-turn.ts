import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { SubagentItem } from '../../src/shared/types'
import { type FakePlan, finish } from '../fixtures/fake-acp-agent'
import {
  agentPid,
  alive,
  type Chat,
  cleanUp,
  end,
  history,
  planFile,
  remove,
  replan,
  scene as run,
  steps,
  until,
  untrust,
} from './agent-chat'

const scene = (plan: FakePlan, act: (chat: ReturnType<typeof withHelper>) => Promise<void>) =>
  run(plan, (chat) => act(withHelper(chat)))
function withHelper(chat: Chat) {
  const { controller, turn } = chat
  const helper = (id = 'helper') =>
    turn()?.items.find((item): item is SubagentItem => item.kind === 'subagent' && item.id === id)
  return {
    ...chat,
    helper,
    /** Sends a message, and gives Gui a moment with the agent's answer; the helper goes on. */
    async answered() {
      const { length } = steps()
      assert.equal(controller.send('Do it with a helper'), true)
      await until('the agent answered', () => steps().includes('prompt', length))
      await until('the helper is there', () => helper() !== undefined)
      await sleep(100)
    },
  }
}

try {
  // The helper outlives the answer: the message is at work until it's done, and so is its Undo.
  await scene({ subagent: {} }, async ({ controller, turn, helper, meta, answered }) => {
    await answered()
    assert.equal(helper()?.status, 'running', 'a subagent still at work was shown as done')
    assert.equal(turn()?.status, 'running')
    assert.equal(controller.turnRunning, true)
    replan({})
    assert.equal(controller.send('And this'), true)
    assert.equal(meta().queue.length, 1)
    end('helper')
    await until('the second message ended', () => {
      const { turns } = controller.snapshot()
      return turns.length === 2 && turns[1].status === 'done'
    })
    const [first] = controller.snapshot().turns
    assert.equal(first.status, 'done')
    assert.deepEqual(
      first.items.flatMap((item) => (item.kind === 'subagent' ? [item.status] : [])),
      ['done'],
    )
    assert.deepEqual(steps(), [
      ...['start', 'new', 'before', 'prompt', 'end:helper', 'after'],
      ...['before', 'prompt', 'after'],
    ])
  })

  // Stop reaches it, and holds back what waits. It may write until it has ended: the version after
  // the message is taken then, whether the agent itself had answered or only does on being stopped.
  for (const busy of [false, true]) {
    const subagent = { busy, endMs: 300 }
    await scene({ subagent }, async ({ controller, turn, helper, meta, answered, over }) => {
      await answered()
      controller.send('And this')
      await controller.cancel()
      await over()
      assert.equal(turn()?.status, 'cancelled')
      assert.equal(helper()?.status, 'stopped')
      assert.equal(meta().queuePauseReason, 'stopped')
      // Both are told to stop, in either order with its end.
      const ends = steps().filter((step) => !step.startsWith('cancel:'))
      assert.deepEqual(ends.slice(-2), ['end:helper', 'after'])
    })
  }

  // One that never says so holds it for two seconds, and the agent stays.
  await scene({ subagent: { busy: true, endMs: 60_000 } }, async (chat) => {
    await chat.answered()
    const pid = agentPid()
    const at = Date.now()
    await chat.controller.cancel()
    await chat.over()
    assert.ok(Date.now() - at < 5000, 'Stop waited for the agent to be ended')
    assert.equal(chat.turn()?.status, 'cancelled')
    assert.equal(chat.helper()?.status, 'stopped')
    assert.equal(alive(pid), true, 'the agent was ended')
  })

  // One that only started as the agent was told to stop is told too.
  await scene({ subagent: { busy: true, late: true } }, async ({ controller, helper, over }) => {
    controller.send('Do it with a helper')
    await until('the agent works', () => steps().includes('prompt'))
    await controller.cancel()
    await over()
    assert.equal(helper()?.status, 'stopped')
    assert.deepEqual(steps().slice(-3), ['cancel:helper', 'end:helper', 'after'])
  })

  // So does its own stop button; the message is then done.
  await scene({ subagent: {} }, async ({ controller, turn, helper, answered, over }) => {
    await answered()
    controller.stopSubagent(turn()?.id ?? '', 'helper')
    await over()
    assert.equal(turn()?.status, 'done')
    assert.equal(helper()?.status, 'stopped')
  })

  // It asks something after the answer: the user is asked.
  await scene({ subagent: { asks: true } }, async ({ controller, turn, answered, over }) => {
    let attention = 0
    controller.on('attention', () => attention++)
    await answered()
    const asked = () => turn()?.items.find((item) => item.kind === 'permission')
    await until('it asked', () => asked() !== undefined)
    const question = asked()
    assert.ok(question?.kind === 'permission')
    assert.equal(question.resolved, null)
    assert.equal(question.subagent, 'helper')
    assert.equal(attention, 1)
    controller.respondPermission(turn()?.id ?? '', question.id, 'yes')
    end('helper')
    await over()
    assert.equal(turn()?.status, 'done')
    assert.ok(steps().includes('answer:yes'))
  })

  // It starts one of its own, which works on after it.
  await scene({ subagent: { nested: true } }, async ({ turn, helper, answered, over }) => {
    await answered()
    end('helper')
    await until('the first one ended', () => helper()?.status === 'done')
    assert.equal(helper('nested')?.status, 'running')
    assert.equal(turn()?.status, 'running')
    end('nested')
    await over()
    assert.equal(turn()?.status, 'done')
    assert.equal(helper('nested')?.status, 'done')
    assert.deepEqual(steps().slice(-3), ['end:helper', 'end:nested', 'after'])
  })

  // Handed more work by a later message, it holds that one too, and leaves the first alone.
  await scene({ subagent: {} }, async ({ controller, helper, answered, over }) => {
    await answered()
    end('helper')
    await over()
    await remove(finish(planFile, 'helper'))
    const before = JSON.stringify(controller.snapshot().turns[0])
    await answered()
    assert.equal(helper()?.status, 'running')
    end('helper')
    await over()
    assert.equal(helper()?.status, 'done')
    assert.equal(JSON.stringify(controller.snapshot().turns[0]), before)
  })

  // One the agent only announced may never be said to end: it holds nothing up.
  await scene({ subagent: { quiet: true } }, async ({ controller, turn, helper, over }) => {
    controller.send('Do it with a helper')
    await over()
    assert.equal(turn()?.status, 'done')
    assert.equal(helper()?.status, 'done')
  })

  // The agent's own work failed: the turn fails, once the helper is through.
  await scene({ subagent: {}, fails: true }, async ({ turn, helper, answered, over }) => {
    await answered()
    assert.equal(turn()?.status, 'running')
    end('helper')
    await over()
    assert.equal(turn()?.status, 'error')
    assert.equal(helper()?.status, 'done')
    assert.deepEqual(steps().slice(-2), ['end:helper', 'after'])
  })

  // The agent quits while only the helper works: nothing says that it was done.
  await scene({ subagent: {} }, async ({ turn, helper, meta, answered, over }) => {
    await answered()
    process.kill(agentPid())
    await over()
    assert.equal(turn()?.status, 'error')
    assert.match(turn()?.error ?? '', /stopped unexpectedly/)
    assert.equal(helper()?.status, 'stopped')
    assert.equal(meta().status, 'error')
  })

  // So does Codex itself, and its adapter lives on: that failed too, and the next message works.
  // While others work, one it loses sight of was only closed.
  await scene(
    { subagent: { lost: true, nested: true } },
    async ({ controller, turn, helper, answered, over }) => {
      await answered()
      end('helper')
      await until('one is gone', () => helper()?.status === 'stopped')
      await sleep(50)
      assert.equal(controller.busy, true)
      end('nested')
      await over()
      assert.equal(turn()?.status, 'error')
      assert.match(turn()?.error ?? '', /stopped unexpectedly/)
      assert.equal(helper()?.status, 'stopped')
      replan({})
      controller.send('And this')
      await over()
      assert.equal(turn()?.status, 'done')
      assert.equal(steps().filter((step) => step === 'start').length, 1)
    },
  )

  // A new chat stops it, and archives the old one as stopped.
  await scene({ subagent: {} }, async ({ root, controller, answered }) => {
    await answered()
    assert.equal(await controller.reset(), true)
    assert.deepEqual(controller.snapshot().turns, [])
    assert.equal(controller.busy, false)
    const archived = await history.loadArchived(root, (await history.listArchived(root))[0].id)
    assert.deepEqual(
      archived?.turns.map((turn) => turn.status),
      ['cancelled'],
    )
    assert.ok(steps().includes('end:helper'))
  })

  // Closed or quit meanwhile: the message was cut off, and can be picked up again.
  await scene({ subagent: {} }, async ({ controller, file, answered }) => {
    await answered()
    await controller.dispose()
    const [turn] = (await history.loadHistory(file))?.turns ?? []
    assert.equal(turn.status, 'cancelled')
    assert.equal(turn.interrupted, true)
    assert.deepEqual(
      turn.items.map((item) => item.kind === 'subagent' && item.status),
      ['stopped'],
    )
  })

  // Trust taken away meanwhile stops the next message, as it does during any reply.
  await scene({ subagent: {} }, async ({ root, controller, turn, meta, answered, over }) => {
    await answered()
    await untrust(root)
    controller.send('And this')
    end('helper')
    await over()
    const { turns } = controller.snapshot()
    assert.deepEqual(
      turns.map(({ status }) => status),
      ['done', 'cancelled'],
    )
    assert.equal(steps().filter((step) => step === 'prompt').length, 1)
    assert.equal(turn()?.items.at(-1)?.kind, 'notice')
    assert.equal(meta().retryTurnId, turn()?.id)
  })
  console.log('Subagents that outlive the answer passed.')
} finally {
  await cleanUp()
}
process.exit(0)
