export type TrustBand = "clean" | "medium" | "high";

export function isValidSecondsPerQuestion(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 600;
}

export function deterministicShuffle<T>(items: readonly T[], seed: string): T[] {
  const shuffled = [...items];
  let state = 2166136261;

  for (const character of seed) {
    state ^= character.charCodeAt(0);
    state = Math.imul(state, 16777619);
  }

  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    const current = shuffled[index] as T;
    const swap = shuffled[swapIndex] as T;
    shuffled[index] = swap;
    shuffled[swapIndex] = current;
  }

  return shuffled;
}

export function getTrustAssessment(violationCount: number): { score: number; band: TrustBand } {
  const count = Math.max(0, Math.floor(violationCount));
  if (count === 0) return { score: 100, band: "clean" };
  if (count <= 2) return { score: Math.max(0, 100 - count * 25), band: "medium" };
  return { score: Math.max(0, 100 - count * 25), band: "high" };
}