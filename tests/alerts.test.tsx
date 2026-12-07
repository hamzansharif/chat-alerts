import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { waitsOf } from '../hooks/register'

const NOW = 1_000_000_000

function other(id: string, extra: Record<string, unknown>) {
  return { id, label: id, status: 'idle', heartbeat: NOW, waitingAgents: [], ...extra }
}

// Stand-ins for the engine beneath the mod; returns what alerts it raised.
function engine(on: On, agents: unknown[] = []) {
  const raised = { notify: [] as string[], sound: 0, toast: [] as string[], status: [] as (string | undefined)[] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('session.id', () => ({ value: 'me' }))
  on('agent.list', () => ({ value: agents as never }))
  on('ui.notify', (_, e) => {
    raised.notify.push(e.text)
    return { value: { isSent: true, channel: 'client' } as const }
  })
  on('audio.play', () => {
    raised.sound++
    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    raised.toast.push(String(e.text))
    return { value: undefined }
  })
  on('ui.status', (_, e) => {
    raised.status.push(e.text)
    return { value: undefined }
  })
  return raised
}

test('waits are keyed by who waits and since when', () => {
  const waits = waitsOf([
    other('a', { status: 'waiting', waitingFor: 'permission prompt', waitingSince: 5 }) as never,
    other('b', { waitingAgents: [{ id: 'x', label: 'research', since: 7 }] }) as never,
    other('c', {}) as never,
  ])
  expect(waits).toEqual([
    { key: 'a|5', text: 'a (permission prompt)' },
    { key: 'b/x|7', text: 'b (agent: research)' },
  ])
})

test('this chat waiting on an approval raises notification, sound and badge', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  const raised = engine(on)

  await $.session.start({ cwd: '/work/mine', surface: 'desktop', isInteractive: true })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })

  expect(raised.notify).toEqual(['mine needs you: permission prompt'])
  expect(raised.sound).toBe(1)
  expect(raised.status.at(-1)).toBe('⚠ 1 chat waiting on you')

  // Staying in the same wait does not alert again; leaving it clears the badge.
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  expect(raised.notify.length).toBe(1)
  await $.session.state({ status: 'busy' })
  expect(raised.status.at(-1)).toBe(undefined)
})

test('an agent of this chat that waits raises the alerts', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  const raised = engine(on, [
    { id: 'g1', description: 'research agent', label: 'r', type: 't', status: 'waiting' },
  ])

  await $.session.start({ cwd: '/work/mine', surface: 'desktop', isInteractive: true })

  expect(raised.notify).toEqual(['mine needs you: agent "research agent" is waiting'])
  expect(raised.sound).toBe(1)
  expect(raised.status.at(-1)).toBe('⚠ 1 chat waiting on you')
})

test('another chat that starts waiting raises an on-screen toast here', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  // A store this test can change, standing in for another session's write.
  const shared = new Map<string, unknown>([['chat:x', other('xray', {})]])
  on('store.keys', () => ({ value: [...shared.keys()] }))
  on('store.get', (_, e) => ({ value: shared.get(e.key) }))
  on('store.set', (_, e) => (shared.set(e.key, e.value), { value: undefined }))
  on('store.delete', (_, e) => (shared.delete(e.key), { value: undefined }))
  const raised = engine(on)

  await $.session.start({ cwd: '/work/mine', surface: 'desktop', isInteractive: true })
  expect(raised.toast).toEqual([])

  shared.set(
    'chat:x',
    other('xray', { status: 'waiting', waitingFor: 'input needed', waitingSince: NOW + 1, heartbeat: NOW + 1 }),
  )
  await clock.advance(5_000)

  expect(raised.toast).toEqual(['Needs you: xray (input needed)'])
  expect(raised.status.at(-1)).toBe('⚠ 1 chat waiting on you')
})

test('a closed chat drops out of the count', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on, {
    'chat:old': other('old', { status: 'waiting', waitingSince: NOW - 9e5, heartbeat: NOW - 9e5 }),
  })
  const raised = engine(on)

  await $.session.start({ cwd: '/work/mine', surface: 'desktop', isInteractive: true })

  expect(raised.status.at(-1)).toBe(undefined)
})
