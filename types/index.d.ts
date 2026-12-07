/** What a chat or agent is doing, as the engine reports it. */
export type RawStatus = 'busy' | 'waiting' | 'idle'

/** An agent of a chat that waits on you. */
export type WaitRow = { id: string; label: string; since: number }

/** One subagent or background agent of a chat. */
export type AgentRow = {
  id: string
  label: string
  status: RawStatus
  lastActiveAt: number
}

/** One step of a chat's task list (its plan or todo tool). */
export type TaskItem = {
  title: string
  status: 'pending' | 'in_progress' | 'completed'
}

/** What one session writes about itself to the shared store. */
export type ChatEntry = {
  id: string
  /** Its folder, then its first prompt: `folder: topic`. */
  label: string
  status: RawStatus
  waitingFor?: string
  waitingSince?: number
  heartbeat: number
  /** Agents of this chat that wait on you. */
  waitingAgents: WaitRow[]
  /** When it last ran a turn; absent from versions before the board. */
  lastActiveAt?: number
  /** Its live agents, any state. */
  agents?: AgentRow[]
  /** Its latest task list. */
  tasks?: TaskItem[]
  /** When its current turn began, while it is busy. */
  busySince?: number
}

/** How fast waits were answered on one day, across every chat. */
export type DayStats = {
  /** Waits answered. */
  answered: number
  /** Their total time waiting, in ms. */
  totalMs: number
  /** The longest one, in ms. */
  longestMs: number
}

/** What the board draws: every live chat and the time it was read. */
export type Board = {
  chats: ChatEntry[]
  now: number
  selfId: string
  /** Today's answered waits; absent before the first. */
  today?: DayStats
  /** Whether the chime and desktop notification are off. */
  isMuted: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'chat-alerts': { board: Shaped<Board> }
  }
}
