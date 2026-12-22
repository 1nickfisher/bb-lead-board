# Lead board (bb plugin)

A bb panel that shows the decisions the factory lead needs from Nick, with the
lead's recommendation on every option, and the factory's activity around them.
It reads the `factory board` state (`~/.local/state/factory/board.json` on
cloudroom3, schema 1 from TYP-1568 or schema 2 from TYP-1795) and stays in step
with the lead by polling it every 20 seconds.

## Branch pilot

This branch uses the install ID `lead-board-pilot` to keep the original plugin
and its settings available for rollback. The full page is
`/plugins/lead-board-pilot/board`. To roll back this pilot, disable
`lead-board-pilot`, enable `lead-board` and stop the dedicated worker.
The mainline installation instructions below still refer to the original ID.

## Lead conversation pilot

The standalone view checks bb for running sessions every 12 seconds while
visible. Moving purple bars identify running sessions. With reduced motion
enabled the bars stay still. Each row opens its thread. Expand the session count for open, waiting
and blocked board work. A project view limits workers to that project's board
links. A directly linked update shows its age under the session. **Task
history** identifies a recent update matched by a unique task key in the
same project and may cover an earlier attempt. Ages refer to those
updates. **Open assignments** counts all board entries in flight, including
waiting and blocked work, independently of bb's live session count.

The question, brief and recommendation stay visible on the card. Expand
**Details** for background and links. See [CARD.md](CARD.md) for the
brief format and deadline tags. **Reply** pins the question to the
composer. Close the target to return to your general draft. An edited or
closed question blocks sending its old draft. Changing targets cancels
pending dictation.

Enter sends a message and queues it if Lead is busy. **Push now** or
Cmd/Ctrl+Enter steers the current turn. You can also push a queued message
from this board by its queue ID. Check the full thread before retrying a
message with an uncertain delivery status.

**Allow voice actions for this call** enables assignment requests through
Steward and individual or future worker model changes. Listen for the exact
readback, then say “confirm” and the three digits. Each action needs a new
code. The checkbox resets at the end of the call. Drafts and decisions keep
their usual manual controls.

## Surfaces

- **Thread side panel:** in the lead thread, open the right panel, choose
  New tab, then **Lead board** under Actions.
- **Sidebar page:** `/plugins/lead-board/board`, for a full-width view.
  `?project=<id>` (or the `project/<id>` sub-path the page navigates to)
  opens one project's view.

## Views (schema 2)

- **Home** puts a focused message box below a single decision and a short
  conversation preview. Activity and Projects open on demand. The full
  thread remains available for tool activity, long history and delivery
  checks. Opening a blank bb Home window goes to this page once. A specific
  thread, project or deep link takes precedence. New thread stays available.
- **Call** is optional on the standalone board. The user confirms before
  the host mints a 90-second, microphone-only join grant for a fresh room.
  The dedicated `factory-gemini` worker uses LiveKit Inference
  [Gemini 4 Live](https://docs.livekit.io/agents/models/realtime/gemini/).
  Only after agent readiness does bb request the mic. Calls are billable,
  last at most 15 minutes, and end when leaving the board. The worker can
  navigate, read a fresh needs count and offer a request draft. The call screen selects a voice and lets you share limited board summaries through LiveKit to Gemini. With sharing enabled, the worker can answer questions about visible decisions, recent activity and project progress. Use draft
  inserts editable text. Send marks the request with `[voice relay]` so it
  cannot authorize an approval. See `brain/GEMINI_LIVE.md` in bb-voice.
- **Project list:** collapsed by default to one line, such as "12 projects ·
  2 need you · 1 blocked" (blocked: a project with a blocked in-flight item).
  It opens on click or tap and remembers open or closed for the window
  (session storage). Each chip shows the decisions waiting and a status,
  derived from the feed: **Urgent** (a blocker, urgent tag or imminent or
  overdue deadline),
  **Needs you** (any other waiting decision; warning colour, clock),
  **Active** (work in flight, a merge today or any activity in 24 hours;
  success colour, half-filled circle) or **Quiet** (nothing in 24 hours;
  muted, empty circle). Colour is never the only signal: every chip has the
  icon and the word, and its accessible name spells it out. Chips are ordered
  by status, then name.
- **Project view:** that project's decisions, stats, launch gates, in-flight
  work, coming-up items and recent activity. The side panel has a project
  switcher; the sidebar page uses the chips and a back link.
- **Needs you now** shows one unanswered card. Use the chevron to fold it
  away. Open a status count to browse its compact list. **Urgent** includes explicit
  urgency, blocked work linked directly to the decision and deadlines due
  within 24 hours or overdue. **Pending** contains the other decisions.
  Deadlines sort first within Urgent, then older questions come first. Pick any waiting row to open it.
- **In progress** shows accepted answers still awaiting Lead, with the exact
  answer and its original delivery receipt. **Completed** shows all outcomes
  retained in the board’s done list, newest first. Project views include only
  their own recorded outcomes. Both lists start collapsed. Long histories
  show the first 12 outcomes with a search across all retained outcomes by
  text, decision ID or project, and a button to show the next batch.
- **Recent** sorts: Newest (default); Oldest waiting (blocked events, longest
  waiting first, then the rest newest first); By project (feed order); Needs
  Nick first (events from projects with a waiting decision first). The home
  page also filters by project.
- **Launch gauge:** a segmented bar of the launch's gates (done, in progress,
  blocked, not started), a legend with icons and counts, blocked gates listed
  first, and per-group bars under "All gates by group". Status is shown by
  icon and label as well as colour. Tapping a gate opens its link.
- **Machine hygiene** cards (`tag: machine-hygiene`) show one summary line,
  such as "cloudroom2: 6 unused images, 705 MB", with the inventory collapsed.
- bb's plugin SDK has no tab badge for panel tabs, so the waiting count is
  shown in the page instead.

## Behaviour

- **Explain** on a card posts `explain <decision id>` to the lead thread. It
  answers nothing, so it needs no confirmation and leaves the card as it was.
- Links: `https://` links open with bb's browser preference; `thread:thr_…`
  opens the thread and `file:<absolute path>` opens bb's file preview (a path
  under `thread-storage/<thread>/` opens in that thread's storage, any other
  on the board host). A `repo:` link the feed did not convert, or any other
  form, stays plain text. URLs and thread ids in a card's context are linked
  the same way.
- Tapping an option posts its `phrase`, verbatim, to the lead thread with
  `useSdk().threads.send` under the signed-in user's session, so it is Nick's
  own message. It queues if the lead is mid-turn.
- Production, security, money and unknown risks require confirmation first.
  The dialog shows the original context and the exact phrase to send.
  Lead's read-back rules still apply.
- Once bb accepts an option as sent or queued, the deck advances to the next
  unanswered question. An unconfirmed send stays available and prompts you
  to check the thread and queue before retrying. Reply and Explain keep
  the question open. A changed or reissued decision can be answered again.
  Each window shares one store (`components/sent-store.ts`) across panels.
  It keeps receipts in local storage and blocks duplicate submissions while
  sending. A disappearing question alone never creates a completed record.
- Phrases are kept exactly as the feed wrote them, in what the panel shows and
  sends. An empty phrase, one with leading or trailing whitespace or one over
  the feed's 500-unit limit, or a decision with more than 8 options, disables
  that decision's buttons with a "malformed option" note.
- A legacy decision TYP-1568 marks `invalidLegacy` shows "Needs repair:
  <invalidReason>" with every option disabled; it is never sendable. Each
  decision parses on its own, so one the panel cannot read becomes a
  needs-repair card instead of hiding the board.
- Field lengths are never a parse error. Long text is clipped for display
  only, using `BOARD_LIMITS` in `lib/board.ts` (UTF-16 units). It mirrors
  `schemas/board-limits.json` (TYP-1568, schema 2 fields from TYP-1795);
  `lib/board-limits.test.ts` fails on drift. Until the schema 2 file is in
  the repo it only checks the schema 1 limits are contained;
  `BOARD_LIMITS_FILE=<path> npx vitest run lib/board-limits.test.ts` checks
  another copy exactly. Phrases are always sent whole.
  Legacy `needs add` asks arrive as ordinary single-option
  decisions; an empty tag falls back to the project.
- Freshness: a schema 2 board shows "checked N min ago · last change M min
  ago" and a stale banner only when `checkedAt` is over 10 minutes old. A
  schema 1 board shows "updated N min ago" and the banner after 15 minutes
  without an update. A read
  or parse failure shows an error and keeps the last good board.
- Every card has **Reply** (and so does every recent-activity row): an inline
  box whose text is sent, only on **Send**, as Nick's message starting
  `Re: <card title> [<decision id>]`. Unsent drafts stay in local storage per
  card. The card design is written down in [CARD.md](CARD.md) for the bb-voice
  app to share.
- Voice controls (setting `voice`, off by default): the header has **Read
  aloud** and **Hold to talk** icons, and each card a speaker (reads that card)
  and a microphone (dictates into that card's reply box). Push-to-talk
  transcribes with bb's configured voice service
  (`sdk.system.transcribeVoice`), or the browser's Web Speech API when
  recording or bb transcription is unavailable; the text is always shown for
  editing and sent only when Nick presses Send.
- Reading aloud uses bb-voice's Cartesia voice when the board host has it. The
  plugin's host entry (`host.ts`) runs on the board host, reads
  `CARTESIA_API_KEY` and `CARTESIA_VOICE_ID` from bb-voice's
  `~/.config/bb-voice/brain.env` (or `$BB_VOICE_ENV_FILE`) at call time, and
  returns only mp3 audio through the plugin server; the key never leaves that
  host and is not a plugin setting. Clips are cached on the host by their
  text. Without that voice the panel uses the best installed browser voice
  for the user's language (Premium, Enhanced, Natural or neural first) and
  shows a **Reading voice** picker.

- **Refresh** (header, circular arrows): re-reads board.json at once, then
  asks the board host to rebuild the feed now. The host entry runs one fixed
  command, `/home/agent/code/factory/bin/factory board refresh`, with no
  shell; the rpc takes no input, so the panel can never choose the command
  or its arguments. That command always writes `board.json` in factory's
  state directory (`$FACTORY_STATE_ROOT`, else
  `${XDG_STATE_HOME:-~/.local/state}/factory`), so the host runs it only when
  the `boardPath` setting is that same file (symlinks followed) and otherwise
  shows an error naming both paths. The server allows one rebuild per 15 seconds (a tap
  inside that window says when to try again) and joins a tap made while one
  runs. The icon spins while it runs, and the board is read again when it
  finishes. A failure is shown under the header and the last good board stays.
- **New-decision sound:** when a poll shows a decision id the panel has not
  seen since it opened, it plays a short two-note chime made with WebAudio
  (no audio files) and highlights the new card, with a "New" badge, for 10
  seconds. Never on the first load, at most one chime per poll however many
  are new, and once per id per window, so two open panels do not both chime.
  The bell in the header mutes it (kept in local storage). Browsers only
  allow audio after a user gesture, so the sound arms on the first tap or key
  press in the window, with a small hint until then. It only works while a
  Lead board panel is open (and the board is polled only while visible); it
  is not a notification.

![Projects open and a new card, 360 px, light](docs/screenshots/projects-360-light.png)
![Projects open and a new card, 360 px, dark](docs/screenshots/projects-360-dark.png)
![Side panel width, light](docs/screenshots/projects-420-light.png)
![Side panel width, dark](docs/screenshots/projects-420-dark.png)

These four come from a standalone harness with stand-in theme tokens, so
bb's own button and icon styles are missing from them.

## Loops (v1, read-only)

The sidebar page also has **Loops** (`loops`, and its 7-day review at `loops/review`), opened from the
Loops stat on Home (paused plus failing loops).

- **Data:** `loops.json`, which `factory loops snapshot` writes every 5 minutes beside `board.json`. The page reads it
  from the board path's directory, the same way it finds `needs.json`, through the same file API. A read error keeps
  the last good snapshot, and a file older than its own `staleAfterSeconds` shows a stale banner. Unknown loops are
  never counted as healthy. `fixtures/loops.json` is synthetic sample data.
- **Phrases:** Resume sends `loops: resume <id>` and Fix sends `loops: fix <id>` to the lead thread, as you, the same
  way board options do. The row says "Sent: waiting for the lead" until the loop's state changes. Unknown rows have no
  button.
- **Read-only:** the plugin never pauses, resumes or runs anything, and adds no host call, endpoint or setting. The
  lead acts on the phrase. **Looks good** on the review page is stored in this browser only (keyed by loop and the
  window's last day) and writes nothing to the server.

## Settings

`bb plugin config lead-board` shows them; the three required settings have no
defaults. Until all are set (and valid) the panel shows "Not configured" and
neither polls nor sends anything.

| Key | Example | Meaning |
| --- | --- | --- |
| `boardHostId` | `host_…` | Host that holds board.json |
| `boardPath` | `/path/to/board.json` | Absolute path on that host |
| `leadThreadId` | `thr_…` | Thread that receives option phrases |
| `voice` | `false` (default) | Show the voice controls |
| `leadHome` | `true` (default) | Open the board once on a bare Home startup |
| `geminiLive` | `false` (default) | Enable Call when voice is enabled and the dedicated worker is installed |

## Develop

```sh
npm install --include=dev
npm test            # vitest + the bb plugin test harness
npx tsc --noEmit
bb plugin build .
```

On cloudroom3 the bb CLI's own npm lookup fails during the first build
(`Cannot find module 'npm/package.json'`). Run the build with the system npm
on the module path: `NODE_PATH=/usr/local/lib/node_modules bb plugin build .`

## Install (Nick's step)

Installing needs Nick's approval. Once the branch is merged and on GitHub:

```sh
bb plugin install git:https://github.com/1nickfisher/agent-factory.git@main --subdirectory plugins/lead-board
bb plugin config lead-board        # check the defaults above
```

The bb server needs read access to the repository for a git install.
