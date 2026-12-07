import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { applyPlanCall, donutSvg, kindOf } from '../hooks/look'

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
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

function chat(id: string, extra: Record<string, unknown>) {
  return { id, label: id, status: 'idle', heartbeat: NOW, lastActiveAt: NOW, waitingAgents: [], ...extra }
}

function engine(on: On) {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'me' }))
  on('agent.list', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'chat-control' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
}

test('a chat is idle only after 5 quiet minutes', () => {
  expect(kindOf({ status: 'idle', lastActiveAt: NOW }, NOW + 4 * 60_000)).toBe('active')
  expect(kindOf({ status: 'idle', lastActiveAt: NOW }, NOW + 5 * 60_000)).toBe('idle')
  expect(kindOf({ status: 'busy', lastActiveAt: 0 }, NOW)).toBe('working')
  expect(kindOf({ status: 'waiting', lastActiveAt: 0 }, NOW)).toBe('waiting')
})

test('plan tool calls move the task list', () => {
  const list = applyPlanCall([], {
    items: [
      { content: 'Read', status: 'in_progress' },
      { content: 'Build', status: 'pending' },
    ],
  })
  expect(applyPlanCall(list ?? [], { advance: true })?.map(t => t.status)).toEqual([
    'completed',
    'in_progress',
  ])
})

test('the donut shows the total and pulses while a chat waits', () => {
  const svg = donutSvg({ waiting: 1, working: 1, active: 0, idle: 2 })
  expect(svg).toContain('>4</text>')
  expect(svg).toContain('repeatCount="indefinite"')
  expect(donutSvg({ waiting: 0, working: 1, active: 0, idle: 0 })).not.toContain('repeatCount')
})

test('the board groups chats and shows waits, tasks and agents', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on, {
    'chat:a': chat('alpha', { status: 'waiting', waitingFor: 'permission prompt', waitingSince: NOW }),
    'chat:b': chat('beta', {
      status: 'busy',
      tasks: [
        { title: 'Read', status: 'completed' },
        { title: 'Build the board', status: 'in_progress' },
        { title: 'Test', status: 'pending' },
      ],
      agents: [{ id: 'g', label: 'research agent', status: 'busy', lastActiveAt: NOW }],
    }),
    'chat:c': chat('gamma', { lastActiveAt: NOW - 20 * 60_000 }),
  })
  engine(on)

  await $.session.start({ cwd: '/work/mine', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = (await ui.find({ type: 'Box' }))?.text ?? ''
    expect(all).toContain('Chat Control')
    expect(all).toContain('NEEDS YOU · 1')
    expect(all).toContain('⚠ Waiting on you: permission prompt')
    expect(all).toContain('IN MOTION · 2')
    expect(all).toContain('Build the board')
    expect(all).toContain('1/3')
    expect(all).toContain('research agent')
    expect(all).toContain('IDLE · 1')
    expect(all).toContain('this chat')
    await ui.unmount()
  }
})
