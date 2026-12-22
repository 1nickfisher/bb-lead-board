import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  BOARD_LIMITS,
  clip,
  decisionFingerprint,
  decisionUrgency,
  explainPhrase,
  hasMalformedOption,
  needsConfirmation,
  needsRepair,
  recommendedOption,
  type Decision,
  type DecisionOption,
} from "@/lib/board";
import { askedAge } from "@/lib/freshness";
import { hygieneSummary } from "@/lib/hygiene";
import { decisionContext, decisionReason } from "@/lib/decision-presentation";
import { replyTarget } from "@/lib/reply";
import { decisionScript } from "@/lib/speech";
import { BoardLink, LinkedText } from "./board-link";
import { useDecisionReply } from "./decision-reply";
import { appendText, useDraft } from "./drafts";
import { Glyph } from "./glyphs";
import { ReplyBox, ReplyButton } from "./reply-box";
import type { SentMark } from "./use-sent";
import { HoldToTalkButton, IconButton, useSpeaker } from "./voice";
import "./decision-card.css";

/** The risk badge: every risk but "none" is named, with an icon. */
const RISK_BADGE: Record<Decision["risk"], string | null> = {
  none: null,
  staging: "Staging",
  production: "Production",
  money: "Money",
  security: "Security",
  unknown: "Unrecognised risk",
};

export function DecisionCard({
  decision,
  projectLabel,
  showProject,
  now,
  sent,
  sending,
  onChoose,
  onExplain,
  onSendText,
  voice,
  isNew = false,
  showShortcutHints = false,
}: {
  decision: Decision;
  /** The project's display name. */
  projectLabel: string | null;
  /** Name the project on the card (the home page mixes projects). */
  showProject: boolean;
  now: number;
  sent: SentMark | null;
  sending: boolean;
  onChoose(option: DecisionOption): void;
  onExplain(phrase: string): Promise<void>;
  /** Send Nick's own text to the lead thread (replies). */
  onSendText(text: string): Promise<void>;
  /** The voice setting is on: offer read aloud and push-to-talk. */
  voice: boolean;
  /** Arrived since the panel opened: highlight it briefly. */
  isNew?: boolean;
  /** Show subtle ⌘1..⌘9 keyboard shortcut hints on option buttons. */
  showShortcutHints?: boolean;
}) {
  const [explaining, setExplaining] = useState(false);
  const recommendationId = useId();
  const [replying, setReplying] = useState(false);
  const composerReply = useDecisionReply();
  const target = replyTarget({ kind: "decision", decision });
  const [draft, setDraft] = useDraft(target.draftKey);
  const speaker = useSpeaker();
  const repair = needsRepair(decision);
  const malformed = !repair && hasMalformedOption(decision);
  const rec = recommendedOption(decision);
  const urgency = decisionUrgency(decision, now);
  const urgent = urgency !== null;
  const confirm = needsConfirmation(decision);
  const hygiene = hygieneSummary(decision);
  const age = askedAge(decision.createdAt, now);
  const explain = explainPhrase(decision);
  const project = projectLabel ? clip(projectLabel, BOARD_LIMITS.decision.project) : null;
  // Legacy asks carry an empty tag: fall back to the project.
  const topic = decision.tag?.split(/[·|]/).map(part => part.trim())
    .filter(part => part && !/^(urgent|blocker|blocking)$/i.test(part)).join(" · ");
  const tag = hygiene
    ? "Machine hygiene"
    : topic
      ? clip(topic, BOARD_LIMITS.decision.tag)
      : project;
  const meta = [showProject && tag !== project ? project : null].filter(Boolean);
  const risk = RISK_BADGE[decision.risk];
  const context = hygiene ? { brief: hygiene.summary, background: hygiene.details } : decisionContext(decision.context);
  const reason = decisionReason(rec?.why ?? null);
  const detailLabel = context.background ? "Details · full context" : "Details · links";

  return (
    <article
      className={["lb-card", urgent ? "lb-card-urgent" : null, isNew ? "lb-card-new" : null].filter(Boolean).join(" ")}
      aria-label={decision.title}
      data-decision-id={decision.id}
    >
      <div className="lb-top">
        <span className="lb-title">
          <BoardLink href={decision.link}>{clip(decision.title, BOARD_LIMITS.decision.title)}</BoardLink>
        </span>
        {tag ? <span className="lb-tag">{tag}</span> : null}
      </div>
      {age || meta.length > 0 || risk || urgency || isNew ? (
        <p className="lb-meta">
          {isNew ? (
            <span className="lb-new" data-testid="new-badge">
              New
            </span>
          ) : null}
          {risk ? (
            <span className={confirm ? "lb-risk lb-risk-confirm" : "lb-risk"} data-testid="risk-badge">
              <Glyph name="alert" />
              {risk}
            </span>
          ) : null}
          {urgency ? <span className="lb-decision-urgency" data-testid="urgency-badge">{urgency}</span> : null}
          {age ? (
            <span className={age.old ? "lb-age lb-age-old" : "lb-age"} data-testid="asked-age">
              <Glyph name="clock" />
              {age.label}
              {age.old ? <span className="lb-age-flag">over a day</span> : null}
            </span>
          ) : null}
          {meta.map((item) => (
            <span key={item}>{item}</span>
          ))}
        </p>
      ) : null}
      {context.brief ? <p className={hygiene ? "lb-ctx lb-hyg-sum" : "lb-ctx"}><LinkedText text={context.brief} /></p> : null}
      {context.background && !context.brief ? <p className="lb-decision-cue">Full context is in Details below.</p> : null}
      {rec && reason && !repair && !malformed ? (
        <p className="lb-why"><b>Lead recommends {clip(rec.label, BOARD_LIMITS.option.label)}</b> · {reason}</p>
      ) : null}
      {sent === null ? (
        <div className="lb-opts" role="group" aria-label="Options">
          {decision.options.map((option, index) => (
            <Button
              key={index}
              size="sm"
              variant={option.recommended ? "default" : "outline"}
              data-recommended={option.recommended ? "true" : undefined}
              aria-describedby={option.recommended ? recommendationId : undefined}
              disabled={sending || repair || malformed}
              onClick={event => {
                // The next decision can occupy this exact spot after the first click.
                if (event.detail <= 1) onChoose(option);
              }}
            >
              {option.recommended ? <span className="lb-decision-rec" aria-hidden="true">★</span> : null}
              {clip(option.label, BOARD_LIMITS.option.label)}
              {showShortcutHints && index < 9 ? (
                <kbd className="lb-kbd lb-kbd-opt" aria-hidden="true">
                  ⌘{index + 1}
                </kbd>
              ) : null}
            </Button>
          ))}
          {rec ? <span id={recommendationId} className="lb-sr">Recommended option</span> : null}
        </div>
      ) : (
        <p className="lb-sent" role="status">
          <span>
            Sent: waiting for the lead. You said "
            <span className="lb-phrase" data-testid="sent-phrase">
              {sent.phrase}
            </span>
            "
          </span>
        </p>
      )}
      {sent === null && confirm && !repair && !malformed ? <p className="lb-decision-boundary">Review and confirm before sending to Lead.</p> : null}
      {repair ? (
        <p className="lb-malformed" role="note">
          Needs repair: {clip(decision.invalidReason ?? "the lead must fix this decision", BOARD_LIMITS.option.why)}
        </p>
      ) : null}
      {sent === null && malformed ? (
        <p className="lb-malformed" role="note">
          Malformed option: a phrase is empty, too long or has extra spaces, or there are too many
          options, so these buttons are off until the lead fixes the board.
        </p>
      ) : null}
      {context.background || hygiene?.items.length || decision.links.length > 0 || explain ? (
        <div className="lb-card-foot">
          {context.background || hygiene?.items.length || decision.links.length > 0 ? <details className={hygiene ? "lb-decision-details lb-hyg" : "lb-decision-details"}>
            <summary>{detailLabel}</summary>
            {context.background ? <p><LinkedText text={context.background} /></p> : null}
            {hygiene?.items.length ? <ul>{hygiene.items.map((item, index) => <li key={index}><span className="lb-mono">{item.name}</span> <span className="lb-muted">{item.size}</span></li>)}</ul> : null}
            {decision.links.length > 0 ? <ul className="lb-links" aria-label="Links">{decision.links.map((link, index) => <li key={index}>
              <BoardLink href={link.href} icon className="lb-chip-link">{clip(link.label, BOARD_LIMITS.option.label)}</BoardLink>
            </li>)}</ul> : null}
          </details> : <span />}
          {explain ? (
            <div className="lb-card-acts">
              {voice && speaker?.engine ? (
                <IconButton
                  label={speaker.speakingKey === decision.id ? "Stop reading this card" : "Read this card aloud"}
                  pressed={speaker.speakingKey === decision.id}
                  onClick={() => speaker.toggle(decision.id, [decisionScript(decision)])}
                >
                  <Glyph name={speaker.speakingKey === decision.id ? "stop" : "speaker"} />
                </IconButton>
              ) : null}
              {voice ? (
                <HoldToTalkButton
                  key={decisionFingerprint(decision)}
                  label={`Hold to talk about: ${decision.title}`}
                  onText={(text) => {
                    if (composerReply) composerReply.open(decision, text);
                    else {
                      setDraft((previous) => appendText(previous, text));
                      setReplying(true);
                    }
                  }}
                />
              ) : null}
              <ReplyButton
                open={composerReply ? composerReply.targetId === decision.id : replying}
                label={`Reply: ${decision.title}`}
                onToggle={() => {
                  if (composerReply) {
                    if (composerReply.targetId === decision.id) composerReply.close();
                    else composerReply.open(decision);
                  } else setReplying((open) => !open);
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                className="lb-explain text-muted-foreground hover:text-foreground"
                disabled={explaining}
                aria-label={`Explain: ${decision.title}`}
                onClick={() => {
                  setExplaining(true);
                  void onExplain(explain).finally(() => setExplaining(false));
                }}
              >
                Explain
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {replying && !composerReply && explain ? (
        <ReplyBox
          target={target}
          subject={decision.title}
          draft={draft}
          setDraft={setDraft}
          voice={false}
          onSend={onSendText}
          onClose={() => setReplying(false)}
        />
      ) : null}
    </article>
  );
}
