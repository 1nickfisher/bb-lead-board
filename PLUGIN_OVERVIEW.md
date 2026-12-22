The factory lead keeps a board of what it needs from you. This panel shows that
board beside the lead thread, so you stop scrolling for decisions.

## What you get

- **An open, calm workspace stage:** Empty when nothing needs you ("All clear"),
  so dashboard telemetry stays out of the way until you ask for it.
- **Single-card decision deck:** One waiting decision in focus at a time
  (urgent first, then pending) with a quiet pager (`Previous`,
  `Put aside`, `Next`), `← / →` navigation, and `⌘1`–`⌘9` option shortcuts
  (production, security, money and unrecognised risks still require confirmation).
- **Lead composer** keeps general chat and decision replies separate.
  A reply stays attached to the selected question when the deck advances.
- **Running sessions** show recent linked milestones when the board has
  them. Project counts include open assignments waiting for work to resume.
- **Tucked bottom corner micro-strips:**
  - Bottom-left **Activity** strip (`Done today · N · Recent`): opens a
    dismissible drawer with done-today items and sortable/filterable recent
    activity (with inline Reply on every row).
  - Bottom-right **Workspace** strip (`Projects · open assignments · waiting · ⌘B`):
    opens a dismissible drawer with project chips, today's stats, launch gauges,
    in-flight/coming-up lists, and Loops attention count.
- **Reply** on every card and activity row: type or dictate, edit, then send
  it as your own message, with a reference to the card.
- "checked N min ago · last change M min ago", and a warning only when the
  feed has not checked the board for over 10 minutes.

## How it works

The panel reads `board.json` from the factory control host through bb's file
API every 20 seconds. Tapping an option posts its exact phrase to the lead
thread as your own message, the same as typing it. Production, security and
money decisions ask you to confirm first. The panel never approves anything by
itself: the lead still reads production approvals back to you in the thread.

Optional voice controls (off by default) read the board or one card aloud,
in bb-voice's voice when the board host has it, and let you dictate a note or
a reply. You always see and confirm a voice note before it is sent.
