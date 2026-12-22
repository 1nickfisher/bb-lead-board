/** Card copy comes from the feed. A blank line lets its author separate a short brief from supporting context. */
export function decisionContext(context: string | null): { brief: string | null; background: string | null } {
  const text = context?.trim() ?? "";
  if (!text) return { brief: null, background: null };
  const split = /\n\s*\n/.exec(text);
  if (split?.index !== undefined) {
    const brief = text.slice(0, split.index).trim();
    const background = text.slice(split.index + split[0].length).trim();
    if (brief.length <= 220) return { brief: brief || null, background: background || null };
  }
  if (text.length <= 220) return { brief: text, background: null };
  // For older prose, preview a whole opening sentence. Do not infer an
  // approval or extract keywords. Keep the complete original in Details.
  const first = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "sentence" }).segment(text).containing(0)?.segment.trim()
    : null;
  const preview = first && first.length <= 180 && /[.!?]$/.test(first) ? first : null;
  return { brief: preview, background: text };
}

export function decisionReason(why: string | null): string | null {
  const text = why?.trim().replace(/^because\s+/i, "") ?? "";
  return text || null;
}
