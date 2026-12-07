# chat-alerts

A Claude Code mod that shows every Claude Code chat on this computer, desktop and terminal, on one live board, and alerts you when any chat or agent is waiting on you.

## The Chat Control board

Type `/chat-control` to open it in a pane beside the chat.

- A ring of all your chats by state, with the total in the middle. It pulses red while anything waits on you.
- Four count tiles: need you, working, active, and idle. A chat goes idle after 5 quiet minutes.
- An "All tasks" progress bar across every chat's task list.
- Sections for Needs you, In motion, and Idle. Each chat card shows:
  - its folder and first prompt
  - how long it has been waiting or working
  - what it waits on
  - its agents
  - a task bar with the last, current and next step
- Today's stats: waits answered, the average time to answer, and the longest wait.
- A button that mutes the chime and desktop notification. Toasts still show.

## The alerts

When a chat, or a subagent or background agent of a chat, starts waiting on you (a permission prompt, a question, a plan to approve):

- the waiting chat sends a desktop notification and plays a chime
- every open chat shows an on-screen toast
- the status line shows `⚠ N chats waiting on you`

Everything runs locally. No account or setup is needed.

## Install

At the prompt of a Claude Code session, type:

```
/plugin install chat-alerts --marketplace hamzansharif/chat-alerts
```

Answer `y` to add the marketplace, then choose a scope. Start a new chat, or restart open ones, for the mod to load.

From a shell, the same is:

```bash
claude plugin marketplace add hamzansharif/chat-alerts
```

```bash
claude plugin install chat-alerts@chat-alerts
```

In the Claude desktop app, run the `/plugin install` line above in a Code session.

## Notes

- The board draws its graphics as SVG on desktop and falls back to text in the terminal.
- Each chat writes its own state every 5 seconds to a store the mod's sessions share. A chat that stops writing for 60 seconds drops off the board.

## License

MIT
