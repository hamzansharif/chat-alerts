import { atom, read, update } from 'claude-code'
import type { EngineInterface as Api, Register } from 'claude-code'

import type { AgentRow, Board, ChatEntry, DayStats, RawStatus, TaskItem, WaitRow } from '../types'
import {
  COLOR,
  IDLE_AFTER_MS,
  PLAN_TOOLS,
  ago,
  applyPlanCall,
  chatKind,
  dayOf,
  donutSvg,
  kindOf,
  orbSvg,
  span,
  taskBarSvg,
  taskWindow,
} from './look'
import type { Kind } from './look'

// Each session writes what it is doing (and whether it, or an agent of its,
// waits on you) to a store all sessions share. From that every chat raises
// the alerts, shows the waiting count, and draws the Chat Control board.

export type { ChatEntry } from '../types'

const KEY_PREFIX = 'chat:'
/** How often each session writes itself and reads the others. */
const BEAT_MS = 5_000
/** A chat whose session stopped writing this long ago has closed. */
const STALE_MS = 60_000
const SOUND = 'sounds/chime.wav'
const PANE = 'chat-control'
const COMMAND = 'chat-control'
/** Store key: whether the chime and desktop notification are off. */
const MUTE_KEY = 'settings:muted'
/** Store key prefix: one day's answered waits, `stats:2026-12-07`. */
const STATS_PREFIX = 'stats:'

// Change the tag when Board's fields change: an earlier value is declined.
const board = atom(
  { plugin: 'chat-alerts', key: 'board' } as const,
  { chats: [], now: 0, selfId: '', isMuted: false } as Board,
  { shape: 'board-2' },
)

function folder(cwd: string): string {
  const parts = cwd.split('/').filter(Boolean)

  return parts[parts.length - 1] ?? cwd
}

/** Every wait a set of chats holds, each keyed by who waits and since when. */
export function waitsOf(chats: readonly ChatEntry[]): { key: string; text: string }[] {
  const waits: { key: string; text: string }[] = []
  for (const chat of chats) {
    if (chat.status === 'waiting') {
      waits.push({
        key: `${chat.id}|${chat.waitingSince}`,
        text: `${chat.label} (${chat.waitingFor ?? 'input needed'})`,
      })
    }
    for (const a of chat.waitingAgents ?? []) {
      waits.push({
        key: `${chat.id}/${a.id}|${a.since}`,
        text: `${chat.label} (agent: ${a.label})`,
      })
    }
  }

  return waits
}

function agentStatus(status: string): RawStatus {
  if (status === 'waiting') return 'waiting'
  if (status === 'running' || status === 'pending') return 'busy'

  return 'idle'
}

const ORDER: Record<Kind, number> = { waiting: 0, working: 1, active: 2, idle: 3 }

// Module variables start over at each reload; session.start runs again then.
let me: ChatEntry | undefined
let place = ''
let topic = ''
let tasks: TaskItem[] = []
let isPrimed = false
/** A state heard before session.start set `me` up, applied once it has. */
let early: { status: RawStatus; waitingFor?: string } | undefined
const seenWaits = new Set<string>()

async function alertMine($: Api, what: string) {
  const text = `${me?.label ?? 'A chat'} needs you: ${what}`
  if ((await $.store.get(MUTE_KEY).catch(() => false)) === true) {
    $.ui.toast(text)
    return
  }
  void $.audio.play({ asset: SOUND }).catch(() => undefined)
  const sent = await $.ui
    .notify(text, { title: 'Claude chat waiting', key: `wait:${me?.id}` })
    .catch(() => undefined)
  if (!sent?.isSent) $.ui.toast(text)
}

/** Count one answered wait towards today's stats. */
async function recordWait($: Api, ms: number) {
  const key = STATS_PREFIX + dayOf(await $.clock.now())
  const was = (await $.store.get(key).catch(() => undefined)) as DayStats | undefined
  const day: DayStats = {
    answered: (was?.answered ?? 0) + 1,
    totalMs: (was?.totalMs ?? 0) + ms,
    longestMs: Math.max(was?.longestMs ?? 0, ms),
  }
  await $.store.set(key, day).catch(() => undefined)
}

/** Turn the chime and desktop notification off or back on, for every chat. */
async function toggleMute($: Api) {
  const isMuted = (await $.store.get(MUTE_KEY).catch(() => false)) === true
  await $.store.set(MUTE_KEY, !isMuted).catch(() => undefined)
  await update($, board, b => ({ ...b, isMuted: !isMuted }))
}

async function save($: Api) {
  if (!me) return
  const now = await $.clock.now()
  const before = new Map(me.waitingAgents.map(a => [a.id, a]))
  const seen = new Map((me.agents ?? []).map(a => [a.id, a]))
  const listed = await $.agent.list().catch(() => [])
  const waitingAgents: WaitRow[] = []
  const agents: AgentRow[] = []
  for (const info of listed) {
    if (['completed', 'failed', 'killed'].includes(info.status)) continue
    const label = info.description || info.label || info.type
    const status = agentStatus(info.status)
    agents.push({
      id: info.id,
      label,
      status,
      lastActiveAt: status === 'busy' ? now : (seen.get(info.id)?.lastActiveAt ?? now),
    })
    if (status !== 'waiting') continue
    const was = before.get(info.id)
    if (!was) void alertMine($, `agent "${label}" is waiting`)
    waitingAgents.push({ id: info.id, label, since: was?.since ?? now })
  }
  me = {
    ...me,
    label: topic ? `${place}: ${topic}` : place,
    heartbeat: now,
    lastActiveAt: me.status === 'busy' ? now : (me.lastActiveAt ?? now),
    waitingAgents,
    agents,
  }
  if (tasks.length > 0) me.tasks = tasks
  else delete me.tasks
  if (me.status === 'busy') me.busySince = me.busySince ?? now
  else delete me.busySince
  await $.store.set(KEY_PREFIX + me.id, me).catch(() => undefined)
}

async function refresh($: Api) {
  const now = await $.clock.now()
  const chats: ChatEntry[] = []
  for (const key of await $.store.keys()) {
    if (!key.startsWith(KEY_PREFIX)) continue
    const chat = (await $.store.get(key)) as ChatEntry | undefined
    if (!chat || typeof chat.heartbeat !== 'number') continue
    if (now - chat.heartbeat > STALE_MS) {
      await $.store.delete(key).catch(() => undefined)
      continue
    }
    chats.push({ ...chat, waitingAgents: chat.waitingAgents ?? [] })
  }
  chats.sort(
    (a, b) =>
      ORDER[chatKind(a, now)] - ORDER[chatKind(b, now)] ||
      (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0),
  )

  // On-screen toast in this session for any chat that newly waits.
  for (const w of waitsOf(chats)) {
    if (seenWaits.has(w.key)) continue
    seenWaits.add(w.key)
    if (isPrimed) $.ui.toast(`Needs you: ${w.text}`)
  }
  isPrimed = true

  // Badge: the count of chats waiting on you, in the status line.
  const waiting = chats.filter(
    c => c.status === 'waiting' || c.waitingAgents.length > 0,
  ).length
  $.ui.status(
    waiting === 0
      ? undefined
      : `⚠ ${waiting} chat${waiting === 1 ? '' : 's'} waiting on you`,
  )

  const today = (await $.store.get(STATS_PREFIX + dayOf(now)).catch(() => undefined)) as
    | DayStats
    | undefined
  const isMuted = (await $.store.get(MUTE_KEY).catch(() => false)) === true

  await update($, board, () => ({ chats, now, selfId: me?.id ?? '', today, isMuted }))
}

async function tick($: Api) {
  await save($)
  await refresh($)
}

const WORD: Record<Kind, string> = {
  waiting: 'NEEDS YOU',
  working: 'WORKING',
  active: 'ACTIVE',
  idle: 'IDLE',
}
const GLYPH: Record<Kind, string> = { waiting: '◉', working: '◐', active: '●', idle: '○' }

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const ran = await next(e)
    const now = await $.clock.now()
    const id = await $.session.id()
    place = folder(e.cwd)
    // After a reload or resume, keep this chat's topic, activity and tasks.
    const kept = (await $.store.get(KEY_PREFIX + id).catch(() => undefined)) as
      | ChatEntry
      | undefined
    const colon = kept?.label.indexOf(': ') ?? -1
    if (!topic && kept && colon > 0) topic = kept.label.slice(colon + 2)
    if (tasks.length === 0 && kept?.tasks) tasks = kept.tasks
    me = {
      id,
      label: place,
      status: early?.status ?? 'idle',
      heartbeat: now,
      lastActiveAt: early?.status === 'busy' ? now : (kept?.lastActiveAt ?? now),
      waitingAgents: [],
    }
    if (early?.status === 'waiting') {
      me.waitingFor = early.waitingFor ?? 'input needed'
      me.waitingSince = now
    }
    early = undefined
    // The board is extra: the alerts run even where it cannot be set up.
    await $.command
      .register({
        name: COMMAND,
        description: 'Open the Chat Control board of all your Claude chats',
      })
      .catch(() => undefined)
    void $.ui.open({ id: PANE, title: 'Chat Control' }).catch(() => undefined)
    $.clock.every(BEAT_MS, () => tick($))
    await tick($)

    return ran
  })

  on('command.run', { command: COMMAND }, async $ => {
    await $.ui.open({ id: PANE, title: 'Chat Control' })

    return { text: 'Chat Control opened.' }
  }).catch(() => ({ text: 'Chat Control could not open.' }))

  on('prompt.submit', async ($, e, next) => {
    try {
      // Drop tags the app wraps around a prompt (`<system-reminder>…`) first.
      const words = e.text
        .replace(/<([a-z-]+)[^>]*>[\s\S]*?<\/\1>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (!topic && !e.isMeta && words && !words.startsWith('/') && !words.startsWith('<')) {
        topic = words.slice(0, 50)
      }
    } catch {
      // Never let the alerts hold up a prompt.
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    try {
      if (PLAN_TOOLS.has(e.tool)) {
        const moved = applyPlanCall(tasks, e as unknown as Readonly<Record<string, unknown>>)
        if (moved) tasks = moved
      }
    } catch {
      // A task list it cannot read never holds up the tool call.
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.state', async ($, e, next) => {
    const ran = await next(e)
    if (!me) {
      early = { status: e.status, waitingFor: e.waitingFor }
      return ran
    }
    const now = await $.clock.now()
    const wasWaiting = me.status === 'waiting'
    const wasBusy = me.status === 'busy'
    const { waitingFor: _w, waitingSince: since, busySince, ...rest } = me
    me = {
      ...rest,
      status: e.status,
      lastActiveAt: e.status === 'busy' || wasBusy ? now : me.lastActiveAt,
    }
    if (e.status === 'busy') me.busySince = wasBusy ? (busySince ?? now) : now
    // A wait that ended was answered: count how long it took.
    if (wasWaiting && e.status !== 'waiting' && since) void recordWait($, now - since)
    // The app ticks off the step in progress when a turn ends.
    if (e.status === 'idle' && wasBusy) {
      tasks = tasks.map(t => (t.status === 'in_progress' ? { ...t, status: 'completed' } : t))
    }
    if (e.status === 'waiting') {
      me.waitingFor = e.waitingFor ?? 'input needed'
      me.waitingSince = wasWaiting ? (since ?? now) : now
      if (!wasWaiting) void alertMine($, me.waitingFor)
    }
    await tick($)

    return ran
  })

  on('session.end', async ($, e, next) => {
    if (me) await $.store.delete(KEY_PREFIX + me.id).catch(() => undefined)

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button } = table
    const Svg = 'Svg' in table ? table.Svg : undefined
    const { chats, now, selfId, today, isMuted } = await read($, board)
    const counts: Record<Kind, number> = { waiting: 0, working: 0, active: 0, idle: 0 }
    for (const c of chats) counts[chatKind(c, now)]++
    const active = counts.working + counts.active
    const agentCount = chats.reduce((n, c) => n + (c.agents ?? []).length, 0)
    const allTasks = chats.flatMap(c => c.tasks ?? [])
    const allDone = allTasks.filter(t => t.status === 'completed').length

    const orb = (kind: Kind) =>
      Svg ? (
        <Svg source={orbSvg(kind)} alt={WORD[kind]} width={20} height={20} isInteractive />
      ) : (
        <Text color={COLOR[kind]}>{GLYPH[kind]}</Text>
      )

    const bar = (done: number, total: number, color: string) =>
      Svg ? (
        <Svg
          source={taskBarSvg(done, total, color)}
          alt={`${done} of ${total} tasks done`}
          height={6}
          isInteractive
        />
      ) : (
        <Text color={color}>
          {`${'█'.repeat(Math.round((done / total) * 20))}${'░'.repeat(20 - Math.round((done / total) * 20))}`}
        </Text>
      )

    const tile = (kind: Kind, n: number, label: string) => (
      <Box
        flexDirection="column"
        alignItems="center"
        flexGrow={1}
        borderStyle="round"
        borderColor={n > 0 ? COLOR[kind] : COLOR.track}
        paddingX="sm"
      >
        <Text bold size="heading" color={n > 0 ? COLOR[kind] : undefined} dimColor={n === 0}>
          {String(n)}
        </Text>
        <Text dimColor size="caption">
          {label}
        </Text>
      </Box>
    )

    const section = (kind: Kind, title: string, list: ChatEntry[]) =>
      list.length === 0 ? null : (
        <Box flexDirection="column" gap="sm">
          <Text color={COLOR[kind]} bold size="caption">
            {`${title} · ${list.length}`}
          </Text>
          {kind === 'idle' ? (
            <Box flexDirection="column" gap="xs">
              {list.map(chat => idleRow(chat))}
            </Box>
          ) : (
            list.map(chat => card(chat))
          )}
        </Box>
      )

    const idleRow = (chat: ChatEntry) => (
      <Box flexDirection="row" gap="sm" alignItems="center" paddingX="sm">
        {orb('idle')}
        <Box flexGrow={1}>
          <Text dimColor wrap="truncate-end">
            {`${chat.label}${chat.id === selfId ? ' · this chat' : ''}`}
          </Text>
        </Box>
        <Text dimColor size="caption">
          {ago(now - (chat.lastActiveAt ?? now))}
        </Text>
      </Box>
    )

    const card = (chat: ChatEntry) => {
      const kind = chatKind(chat, now)
      const list = chat.tasks ?? []
      const done = list.filter(t => t.status === 'completed').length
      const current = list.find(t => t.status === 'in_progress')
      const agents = chat.agents ?? []
      const since = now - (chat.lastActiveAt ?? now)
      const isSelf = chat.id === selfId
      const when =
        chat.status === 'waiting' && chat.waitingSince
          ? `waiting ${span(now - chat.waitingSince)}`
          : kind === 'working'
            ? `working ${span(now - (chat.busySince ?? chat.lastActiveAt ?? now))}`
            : `last active ${ago(since)}`
      const facts = [
        isSelf ? 'this chat' : '',
        when,
        agents.length ? `${agents.length} agent${agents.length === 1 ? '' : 's'}` : '',
      ].filter(Boolean)

      return (
        <Box
          flexDirection="column"
          gap="sm"
          borderStyle="round"
          borderColor={COLOR[kind]}
          paddingX="md"
          paddingY="sm"
        >
          <Box flexDirection="row" gap="sm" alignItems="center">
            {orb(kind)}
            <Box flexDirection="column" flexGrow={1}>
              <Text bold wrap="truncate-end">
                {chat.label}
              </Text>
              <Text dimColor size="caption">
                {facts.join(' · ')}
              </Text>
            </Box>
            <Text backgroundColor={COLOR[kind]} color="#FFFFFF" bold size="caption">
              {` ${WORD[kind]} `}
            </Text>
          </Box>
          {chat.status === 'waiting' && (
            <Text color={COLOR.waiting} bold>
              {`⚠ Waiting on you: ${chat.waitingFor ?? 'input needed'}`}
            </Text>
          )}
          {(chat.waitingAgents ?? []).map(a => (
            <Text color={COLOR.waiting} bold>
              {`⚠ Agent "${a.label}" is waiting on you (${span(now - a.since)})`}
            </Text>
          ))}
          {list.length > 0 && (
            <Box flexDirection="column" gap="xs">
              <Box flexDirection="row" justifyContent="space-between" gap="sm">
                <Text size="caption" bold wrap="truncate-end">
                  {current?.title || (done === list.length ? 'All tasks done' : 'Up next')}
                </Text>
                <Text dimColor size="caption">
                  {`${done}/${list.length}`}
                </Text>
              </Box>
              {bar(done, list.length, COLOR[kind])}
              {taskWindow(list).map(t => (
                <Text
                  size="caption"
                  wrap="truncate-end"
                  color={t.status === 'in_progress' ? COLOR[kind] : undefined}
                  dimColor={t.status !== 'in_progress'}
                >
                  {`${t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '▸' : '·'} ${t.title}`}
                </Text>
              ))}
            </Box>
          )}
          {kind === 'active' && (
            <Text dimColor size="caption">
              {`goes idle in ${Math.max(1, Math.ceil((IDLE_AFTER_MS - since) / 60_000))}m`}
            </Text>
          )}
          {agents.length > 0 && (
            <Box flexDirection="row" gap="sm" flexWrap="wrap">
              {agents.map(a => {
                const ak = kindOf(a, now)
                const chip = `${GLYPH[ak]} ${a.label}`

                // Only this chat's own agents can be opened from here.
                return isSelf ? (
                  <Button key={a.id} onPress={() => $.ui.view({ agentId: a.id })}>
                    <Text color={COLOR[ak]} size="caption">
                      {chip}
                    </Text>
                  </Button>
                ) : (
                  <Text color={COLOR[ak]} size="caption">
                    {chip}
                  </Text>
                )
              })}
            </Box>
          )}
        </Box>
      )
    }

    const by = (kinds: Kind[]) => chats.filter(c => kinds.includes(chatKind(c, now)))

    return (
      <Box flexDirection="column" gap="md" paddingX="sm" paddingY="sm">
        <Box flexDirection="row" gap="md" alignItems="center">
          {Svg ? (
            <Svg
              source={donutSvg(counts)}
              alt={`${chats.length} chats: ${counts.waiting} need you, ${active} active, ${counts.idle} idle`}
              width={88}
              height={88}
              isInteractive
            />
          ) : null}
          <Box flexDirection="column" gap="xs" flexGrow={1}>
            <Text bold size="title" color={COLOR.working}>
              Chat Control
            </Text>
            <Text dimColor size="caption">
              {`${chats.length} chat${chats.length === 1 ? '' : 's'} · ${agentCount} agent${agentCount === 1 ? '' : 's'} · live every 5s`}
            </Text>
            <Text color={counts.waiting > 0 ? COLOR.waiting : COLOR.active} bold size="caption">
              {counts.waiting > 0
                ? `⚠ ${counts.waiting} waiting on you`
                : chats.length > 0
                  ? '✓ Nothing is waiting on you.'
                  : 'No chats seen yet.'}
            </Text>
          </Box>
        </Box>

        <Box flexDirection="row" gap="sm">
          {tile('waiting', counts.waiting, 'need you')}
          {tile('working', counts.working, 'working')}
          {tile('active', counts.active, 'active')}
          {tile('idle', counts.idle, 'idle')}
        </Box>

        {(allTasks.length > 0 || today) && (
          <Box flexDirection="column" gap="xs">
            {allTasks.length > 0 && (
              <Box flexDirection="column" gap="xs">
                <Box flexDirection="row" justifyContent="space-between" gap="sm">
                  <Text size="caption" bold>
                    All tasks
                  </Text>
                  <Text dimColor size="caption">
                    {`${allDone} of ${allTasks.length} done · ${Math.round((allDone / allTasks.length) * 100)}%`}
                  </Text>
                </Box>
                {bar(allDone, allTasks.length, COLOR.active)}
              </Box>
            )}
            <Text dimColor size="caption">
              {today
                ? `Today: ${today.answered} wait${today.answered === 1 ? '' : 's'} answered · avg ${span(today.totalMs / today.answered)} · longest ${span(today.longestMs)}`
                : 'Today: no waits answered yet'}
            </Text>
          </Box>
        )}

        {section('waiting', 'NEEDS YOU', by(['waiting']))}
        {section('working', 'IN MOTION', by(['working', 'active']))}
        {section('idle', 'IDLE', by(['idle']))}

        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
          <Button onPress={() => toggleMute($)}>
            {isMuted ? '🔕 Chime off: turn on' : '🔔 Chime on: mute'}
          </Button>
          <Text dimColor size="caption">
            /chat-control reopens this
          </Text>
        </Box>
      </Box>
    )
  })
}
