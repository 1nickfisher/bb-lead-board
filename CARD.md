# Decision card

The Lead board pilot reads decisions from the factory board feed. These
presentation rules apply to the bb plugin. The voice app may render the
same questions differently.

## Writing a decision

Use the title for the question. Write a short first paragraph in `context`
that names the tradeoff and exactly what an answer authorizes. Separate
the implementation details with a blank line. Put the recommendation
on the appropriate option and use its `why` for the reason.

> **When should we schedule reopening?**
>
> You’re choosing a date. We’ll ask for a separate approval to switch over.
>
> Allow 75–90 minutes for the first session. The read-only check must pass first.

## Order

Urgent questions come first. Use a whole `tag` segment of `Urgent`, `Blocker`
or `Blocking` for an explicit signal. A UTC tag such as
`Release · Due 2026-12-23T17:00Z` becomes urgent in the last 24 hours
and stays urgent when overdue. Separate segments with `·` or `|`. A primary
link to a blocked worker thread also flags urgency. Expiration, age and risk
alone do not establish a deadline. Within urgent questions, the earliest
deadline comes first. Otherwise the oldest question comes first.

## Anatomy

1. The question, topic, risk, time asked and project identify the decision.
   A label and coloured edge identify urgency. Confirmation follows risk.
2. The brief and recommended choice appear above the options. A star and
   accessible description identify the recommended button. The plugin
   displays the author's reason and never invents a rationale.
3. **Details** contains the background, supporting links and any machine
   inventory. Single paragraphs up to 220 characters stay on the card.
   Longer paragraphs can preview a short opening sentence. Details keeps
   the full text in that case.
4. Sensitive choices show a confirmation step with the exact phrase and the
   original context. Replying or requesting an explanation keeps the card open.
5. **Reply** attaches the question to the main composer. Leaving the reply
   restores general chat. The side panel keeps its inline editor.

## Links

| `href` form | Opens | Icon |
| --- | --- | --- |
| `https://…` | the browser | external arrow |
| `thread:thr_…` | that bb thread (never built into a URL) | speech bubble |
| `file:<absolute path>` | a file preview: a path under `thread-storage/<thread>/` in that thread's storage, any other path on the board host | page |
| `repo:<project>/<path>` | nothing: the feed converts these to GitHub URLs; an unconverted one is plain text | none |

Anything else is plain text.

## Icons and labels

Every icon-only control has an accessible label and a tooltip with the same
words.

| Icon | Label | Does |
| --- | --- | --- |
| Speaker | "Read this card aloud" / "Stop reading this card" | Reads the title, the context (or the hygiene summary), the options, then "Recommended: <label>, because <why>." |
| Microphone | "Hold to talk about: <title>" / "Recording… release to stop" / "Transcribing…" | Hold to record; the text is added to this card's reply box for editing. |
| Speech bubble + "Reply" | "Reply: <title>" | Opens the reply box. |
| "Explain" | "Explain: <title>" | Sends `explain <decision id>`. |
| ★ | Recommended option | Marks the recommended option. |
| Warning triangle | (part of the risk badge) | Marks a risk. |
| Clock | (part of the age) | Marks the age. |

The panel header keeps a speaker ("Read aloud" for every card) and a
microphone ("Hold to talk", a note not tied to a card).

## What a card sends

Everything is sent as Nick's own message to the lead thread, and only when
Nick acts. Nothing is sent automatically.

- **Option:** its `phrase`, exactly as the feed wrote it. Production,
  security, money and unrecognised risks ask for confirmation first.
- **Explain:** `explain <decision id>`. No confirmation; the card is unchanged.
- **Reply:** a reference line, then Nick's text:

  ```
  Re: <card title> [<decision id>]
  <Nick's text>
  ```

  Dictated text fills the same box for editing. The unsent draft is kept per
  card on the device until it is sent. Replies to an activity row start
  `Re: <event text> [<project> <kind> <time>]`.

## States

| State | When | Shows |
| --- | --- | --- |
| Ready | default | the options, enabled |
| Sending | an option is being sent | the options disabled |
| In progress | bb accepted the answer | The next open question appears and the receipt is available in the stack. |
| Completed | The board records an outcome | The outcome appears in the collapsed history. |
| Malformed | an empty phrase, one with leading or trailing spaces, one over 500 characters, more than 8 options, or none | the options disabled, with "Malformed option: …" |
| Needs repair | `invalidLegacy` | the options disabled, with "Needs repair: <invalidReason>" |
| Unreadable | the decision could not be parsed | "Needs repair: the panel could not read this decision"; no options and no actions |

Long text is clipped for display only (limits in `schemas/board-limits.json`);
phrases are never altered.

## Voice

Reading aloud uses bb-voice's Cartesia voice where the board host has it, and
otherwise the best installed voice for the user's language (Premium,
Enhanced, Natural or neural voices first), with a voice picker.
