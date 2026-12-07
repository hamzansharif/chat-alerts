import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { dayOf, span, taskWindow } from '../hooks/look'

const NOW = 1_000_000_000

const PANE = {
  plugin: 'chat-alerts',
  component: 'Pane',
  requestId: 'chat-control',
  props: {
    title: 'Chat Control',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  },
} as const

function chat(id: string, extra: Record<string, unknown>) {
  return { id, label: id, status: 'idle', heartbeat: NOW, lastActiveAt: NOW, waitingAgents: [], ...extra }
}

// Stand-ins for the engine beneath the mod; returns what alerts it raised.
function engine(on: On) {
  const raised = { notify: 0, sound: 0, toast: [] as string[] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('session.id', () => ({ value: 'me' }))
  on('agent.list', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'chat-control' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.notify', () => {
    raised.notify++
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
  return raised
}

test('times read short and the task window centres on the current step', () => {
  expect(span(45_000)).toBe('45s')
  expect(span(3 * 60_000)).toBe('3m')
  expect(span(65 * 60_000)).toBe('1h 5m')
  expect(dayOf(new Date(2026, 11, 7, 23, 59).getTime())).toBe('2026-12-07')
  const list = ['a', 'b', 'c', 'd', 'e'].map((title, i) => ({
    title,
    status: (i < 2 ? 'completed' : i === 2 ? 'in_progress' : 'pending') as never,
  }))
  expect(taskWindow(list).map(t => t.title)).toEqual(['b', 'c', 'd'])
})

test('muted: a wait shows a toast but no chime or desktop notification', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on, { 'settings:muted': true })
  const raised = engine(on)

  await $.session.start({ cwd: '/work/mine', surface: 'desktop', isInteractive: true })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })

  expect(raised.notify).toBe(0)
  expect(raised.sound).toBe(0)
  expect(raised.toast).toContain('mine needs you: permission prompt')
})

test('an answered wait counts towards today', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  engine(on)

  await $.session.start({ cwd: '/work/mine', surface: 'desktop', isInteractive: true })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'idle' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = (await ui.find({ type: 'Box' }))?.text ?? ''
  expect(all).toContain('Today: 1 wait answered')
  await ui.unmount()
})

test('the board shows tiles, overall progress, timers, a checklist and the mute button', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on, {
    'chat:a': chat('alpha', { status: 'waiting', waitingFor: 'a question', waitingSince: NOW - 2 * 60_000 }),
    'chat:b': chat('beta', {
      status: 'busy',
      busySince: NOW - 3 * 60_000,
      tasks: [
        { title: 'Read', status: 'completed' },
        { title: 'Build the board', status: 'in_progress' },
        { title: 'Test', status: 'pending' },
      ],
    }),
  })
  engine(on)

  await $.session.start({ cwd: '/work/mine', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = (await ui.find({ type: 'Box' }))?.text ?? ''
    expect(all).toContain('need you')
    expect(all).toContain('All tasks')
    expect(all).toContain('1 of 3 done · 33%')
    expect(all).toContain('waiting 2m')
    expect(all).toContain('working 3m')
    expect(all).toContain('▸ Build the board')
    expect(all).toContain('✓ Read')
    expect(all).toContain('Chime on: mute')
    await ui.unmount()
  }
})
