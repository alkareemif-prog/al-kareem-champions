export type TrustBand = "clean" | "medium" | "high";
export type QuestionProgressPhase = "started" | "finished";
export type QuestionProgressEvent = {
  question_id: string | null;
  occurred_at: string;
  details: unknown;
};

export const MAX_EXAM_VIOLATIONS = 3;

export function shouldAutoSubmitForViolationCount(violationCount: number): boolean {
  return Math.max(0, Math.floor(violationCount)) >= MAX_EXAM_VIOLATIONS;
}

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

export function getQuestionProgressPhase(details: unknown): QuestionProgressPhase | null {
  if (typeof details !== "object" || details === null || !("phase" in details)) return null;
  const phase = (details as { phase?: unknown }).phase;
  return phase === "started" || phase === "finished" ? phase : null;
}

export function getQuestionIndexFromProgress(
  questionIds: readonly string[],
  progress: QuestionProgressEvent | null | undefined,
): number {
  if (questionIds.length === 0 || !progress?.question_id) return 0;
  const currentIndex = questionIds.indexOf(progress.question_id);
  if (currentIndex < 0) return 0;
  if (getQuestionProgressPhase(progress.details) === "finished") {
    return Math.min(currentIndex + 1, questionIds.length - 1);
  }
  return currentIndex;
}

export function getQuestionProgressStartedAt(
  progress: QuestionProgressEvent | null | undefined,
): number | null {
  if (!progress || getQuestionProgressPhase(progress.details) !== "started") return null;
  const startedAt = Date.parse(progress.occurred_at);
  return Number.isFinite(startedAt) ? startedAt : null;
}

export function getQuestionSecondsRemaining(
  startedAt: number,
  secondsPerQuestion: number,
  now = Date.now(),
): number | null {
  if (!Number.isFinite(startedAt) || !isValidSecondsPerQuestion(secondsPerQuestion)) return null;
  return Math.max(0, Math.ceil((startedAt + secondsPerQuestion * 1000 - now) / 1000));
}

export function getNextSequentialQuestionIndex(currentIndex: number, questionCount: number): number {
  if (!Number.isInteger(questionCount) || questionCount <= 0) return 0;
  return Math.min(Math.max(0, Math.floor(currentIndex)) + 1, questionCount - 1);
}