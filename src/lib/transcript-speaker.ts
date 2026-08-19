export function speakerFromUnknown(value: unknown): number | null {
  if (typeof value !== "object" || value === null || !("words" in value)) {
    return null;
  }

  const words = (value as { words?: Array<{ speaker?: number }> }).words;
  if (!Array.isArray(words) || words.length === 0) {
    return null;
  }

  const speaker = words.find((word) => typeof word.speaker === "number")?.speaker;
  return typeof speaker === "number" ? speaker : null;
}
