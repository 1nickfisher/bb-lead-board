export const GEMINI_VOICES = ["Sulafat", "Achernar", "Charon", "Kore", "Puck", "Aoede"] as const;
export const DEFAULT_GEMINI_VOICE = "Sulafat";
export const VOICE_QUALITY: Record<(typeof GEMINI_VOICES)[number], string> = {
  Sulafat: "Warm", Achernar: "Soft", Charon: "Informative", Kore: "Firm", Puck: "Upbeat", Aoede: "Breezy",
};
