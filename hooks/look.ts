import type { ChatEntry, RawStatus, TaskItem } from '../types'

/** A chat stays "active" this long after its last turn ends. */
export const IDLE_AFTER_MS = 5 * 60_000

/** Colours that read on light and dark backgrounds alike. */
export const COLOR = {
  waiting: '#E5484D',
  working: '#E8784A',
  active: '#30A46C',
  idle: '#8B8D98',
  track: '#8B8D9833',
} as const

export type Kind = 'waiting' | 'working' | 'active' | 'idle'

/** Waiting beats working; active is a turn ended within IDLE_AFTER_MS. */
export function kindOf(
  item: { status: RawStatus; lastActiveAt?: number },
  now: number,
): Kind {
  if (item.status === 'waiting') return 'waiting'
  if (item.status === 'busy') return 'working'

  return now - (item.lastActiveAt ?? 0) < IDLE_AFTER_MS ? 'active' : 'idle'
}

/** A chat is waiting when it, or any agent of it, waits on you. */
export function chatKind(chat: ChatEntry, now: number): Kind {
  if ((chat.waitingAgents ?? []).length > 0) return 'waiting'

  return kindOf(chat, now)
}

export function ago(ms: number): string {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`

  return `${Math.floor(min / 60)}h ago`
}

const FONT = 'font-family="-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif"'

/** A ring split by how many chats are in each state, the total in its middle. */
export function donutSvg(counts: Record<Kind, number>): string {
  const total = counts.waiting + counts.working + counts.active + counts.idle
  const r = 40
  const c = 2 * Math.PI * r
  const gap = total > 1 ? 3 : 0
  let at = 0
  const arcs: string[] = []
  for (const kind of ['waiting', 'working', 'active', 'idle'] as const) {
    const n = counts[kind]
    if (n === 0 || total === 0) continue
    const len = Math.max(0, (n / total) * c - gap)
    arcs.push(
      `<circle cx="56" cy="56" r="${r}" fill="none" stroke="${COLOR[kind]}" stroke-width="12" ` +
        `stroke-dasharray="${len.toFixed(2)} ${(c - len).toFixed(2)}" ` +
        `stroke-dashoffset="${(-at).toFixed(2)}" transform="rotate(-90 56 56)">` +
        `<animate attributeName="stroke-dasharray" from="0 ${c.toFixed(2)}" ` +
        `to="${len.toFixed(2)} ${(c - len).toFixed(2)}" dur="0.6s" fill="freeze"/></circle>`,
    )
    at += (n / total) * c
  }
  const pulse =
    counts.waiting > 0
      ? `<circle cx="56" cy="56" r="52" fill="none" stroke="${COLOR.waiting}" stroke-width="2" opacity="0">` +
        `<animate attributeName="opacity" values="0;0.6;0" dur="1.6s" repeatCount="indefinite"/></circle>`
      : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="112" height="112" viewBox="0 0 112 112">` +
    `<circle cx="56" cy="56" r="${r}" fill="none" stroke="${COLOR.track}" stroke-width="12"/>` +
    arcs.join('') +
    pulse +
    `<text x="56" y="60" text-anchor="middle" font-size="30" font-weight="700" fill="${counts.waiting > 0 ? COLOR.waiting : COLOR.working}" ${FONT}>${total}</text>` +
    `<text x="56" y="76" text-anchor="middle" font-size="9" font-weight="600" letter-spacing="1.5" fill="${COLOR.idle}" ${FONT}>CHATS</text>` +
    `</svg>`
  )
}

/** A small animated light for one chat's state. */
export function orbSvg(kind: Kind): string {
  const color = COLOR[kind]
  const inner =
    kind === 'waiting'
      ? `<circle cx="12" cy="12" r="5" fill="${color}"/>` +
        `<circle cx="12" cy="12" r="5" fill="none" stroke="${color}" stroke-width="2">` +
        `<animate attributeName="r" values="5;11" dur="1.2s" repeatCount="indefinite"/>` +
        `<animate attributeName="opacity" values="0.9;0" dur="1.2s" repeatCount="indefinite"/></circle>`
      : kind === 'working'
        ? `<circle cx="12" cy="12" r="8" fill="none" stroke="${COLOR.track}" stroke-width="3"/>` +
          `<circle cx="12" cy="12" r="8" fill="none" stroke="${color}" stroke-width="3" ` +
          `stroke-linecap="round" stroke-dasharray="14 36">` +
          `<animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></circle>`
        : kind === 'active'
          ? `<circle cx="12" cy="12" r="9" fill="${color}" opacity="0.18"/><circle cx="12" cy="12" r="5" fill="${color}"/>`
          : `<circle cx="12" cy="12" r="5" fill="none" stroke="${color}" stroke-width="2"/>`

  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${inner}</svg>`
}

/** A rounded progress track for a chat's task list. */
export function taskBarSvg(done: number, total: number, color: string): string {
  const w = 240
  const fill = total === 0 ? 0 : Math.round((done / total) * w)

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="6" viewBox="0 0 ${w} 6" preserveAspectRatio="none">` +
    `<rect width="${w}" height="6" rx="3" fill="${COLOR.track}"/>` +
    `<rect width="${fill}" height="6" rx="3" fill="${color}">` +
    `<animate attributeName="width" from="0" to="${fill}" dur="0.5s" fill="freeze"/></rect></svg>`
  )
}

function asStatus(v: unknown): TaskItem['status'] {
  return v === 'completed' || v === 'in_progress' ? v : 'pending'
}

export const PLAN_TOOLS = new Set(['mcp__ccd_turn__update_plan', 'TodoWrite'])

/**
 * The task list after one call of a plan tool: a whole list (`items` or
 * `todos`), or a short move (`advance`, `done`, `start`, 1-based).
 * Undefined when the call says nothing about the list.
 */
export function applyPlanCall(
  tasks: readonly TaskItem[],
  input: Readonly<Record<string, unknown>>,
): TaskItem[] | undefined {
  const whole = Array.isArray(input.items) ? input.items : input.todos
  if (Array.isArray(whole)) {
    return whole.map(raw => {
      const one = (raw ?? {}) as Record<string, unknown>
      return {
        title: String(one.content ?? one.title ?? one.activeForm ?? ''),
        status: asStatus(one.status),
      }
    })
  }
  if (tasks.length === 0) return undefined
  const next = tasks.map(t => ({ ...t }))
  let isChanged = false
  if (input.advance === true) {
    const item = next.find(t => t.status === 'in_progress')
    if (item) item.status = 'completed'
    const after = next.find(t => t.status === 'pending')
    if (after) after.status = 'in_progress'
    isChanged = true
  }
  if (Array.isArray(input.done)) {
    for (const n of input.done) {
      const item = next[Number(n) - 1]
      if (item) item.status = 'completed'
    }
    isChanged = true
  }
  if (typeof input.start === 'number') {
    const item = next[input.start - 1]
    if (item) item.status = 'in_progress'
    isChanged = true
  }

  return isChanged ? next : undefined
}

/** A short length of time: `45s`, `3m`, `1h 5m`. */
export function span(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)

  return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`
}

/** The calendar day a moment falls on, in local time: `2026-12-07`. */
export function dayOf(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Up to three steps around the current one: the last done, the current, what is next. */
export function taskWindow(list: readonly TaskItem[]): TaskItem[] {
  if (list.length <= 3) return [...list]
  let at = list.findIndex(t => t.status === 'in_progress')
  if (at < 0) at = list.findIndex(t => t.status === 'pending')
  if (at < 0) return list.slice(-3)
  const from = Math.max(0, Math.min(at - 1, list.length - 3))

  return list.slice(from, from + 3)
}
