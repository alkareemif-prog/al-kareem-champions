import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AlertTriangle, ChevronRight, Loader2, Maximize, ShieldAlert } from "lucide-react";
import { startAttempt, saveAnswer, submitAttempt, recordProctoringEvent } from "@/lib/exam.functions";
import {
  getNextSequentialQuestionIndex,
  getQuestionIndexFromProgress,
  getQuestionProgressPhase,
  getQuestionProgressStartedAt,
  getQuestionSecondsRemaining,
  isValidSecondsPerQuestion,
  MAX_EXAM_VIOLATIONS,
  shouldAutoSubmitForViolationCount,
  type QuestionProgressEvent,
} from "@/lib/exam-proctoring";
import { useAuth } from "@/hooks/useAuth";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_authenticated/exam/$competitionId")({
  head: () => ({
    meta: [
      { title: "Exam Session — Al Kareem International Foundation" },
      { name: "description", content: "Secure one-question-at-a-time exam session with auto-save and countdown timer." },
      { property: "og:title", content: "Exam Session — Al Kareem International Foundation" },
      { property: "og:description", content: "One attempt per competition, monitored exam session." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ExamPage,
});

type AnswerState = Record<string, { option?: number; text?: string }>;
type ViolationEvent = "camera_interrupted" | "tab_hidden" | "window_blur" | "fullscreen_exit";

function ExamPage() {
  const { t } = useTranslation();
  const { competitionId } = Route.useParams();
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const start = useServerFn(startAttempt);
  const save = useServerFn(saveAnswer);
  const submit = useServerFn(submitAttempt);
  const recordEvent = useServerFn(recordProctoringEvent);

  const [startRequested, setStartRequested] = useState(false);
  const [startPending, setStartPending] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [answers, setAnswers] = useState<AnswerState>({});
  const [index, setIndex] = useState(0);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [questionRemaining, setQuestionRemaining] = useState<number | null>(null);
  const [questionStartedAt, setQuestionStartedAt] = useState<number | null>(null);
  const [attemptReadyFor, setAttemptReadyFor] = useState<string | null>(null);
  const [strikes, setStrikes] = useState(0);
  const [warning, setWarning] = useState(false);
  const [isAdvancing, setIsAdvancing] = useState(false);
  const submittedRef = useRef(false);
  const seededForRef = useRef<string | null>(null);
  const answersRef = useRef<AnswerState>({});
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const strikeCountRef = useRef(0);
  const violationLockRef = useRef(false);
  const startedQuestionRef = useRef<string | null>(null);
  const finishedQuestionRef = useRef<string | null>(null);
  const questionStartedAtRef = useRef<number | null>(null);
  const transitionRef = useRef(false);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["attempt", user?.id ?? "pending-user", competitionId],
    enabled: startRequested && Boolean(user?.id),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
    staleTime: 0,
    queryFn: () => start({ data: { competitionId } }),
  });

  const dataReady = Boolean(startRequested && user?.id && data && !isLoading && !isFetching && !error);
  const resolvedData = dataReady ? data : undefined;
  const attemptId = (resolvedData && !resolvedData.locked
    ? (resolvedData.attempt as any)?.id
    : null) as string | null;
  const questions = useMemo(
    () => (resolvedData && !resolvedData.locked ? ((resolvedData.questions as any[]) ?? []) : []),
    [resolvedData],
  );
  const questionIds = useMemo(() => questions.map((question) => question.id as string), [questions]);
  const safeIndex = Math.min(index, Math.max(questions.length - 1, 0));
  const question = questions[safeIndex];
  const isLast = safeIndex === questions.length - 1;
  const rawSecondsPerQuestion = resolvedData && !resolvedData.locked
    ? (resolvedData.competition as any).seconds_per_question
    : null;
  const secondsPerQuestion = isValidSecondsPerQuestion(rawSecondsPerQuestion)
    ? rawSecondsPerQuestion
    : null;

  const saveMutation = useMutation({
    mutationFn: save,
    onError: () => toast.error(t("exam.saveError")),
  });
  const submitMutation = useMutation({
    mutationFn: submit,
    onSuccess: (result: any) => {
      submittedRef.current = true;
      toast.success(
        result?.needsReview
          ? t("exam.submittedNeedsReview")
          : t("exam.submittedScore", { score: result?.autoScore ?? 0 }),
      );
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      navigate({ to: "/dashboard" });
    },
    onError: () => {
      submittedRef.current = false;
      transitionRef.current = false;
      toast.error(t("exam.submitError"));
    },
  });

  const enqueueAnswerSave = useCallback(
    (questionId: string, answer: AnswerState[string]) => {
      if (!attemptId) return Promise.resolve();
      const nextWrite = saveQueueRef.current
        .catch(() => undefined)
        .then(() => saveMutation.mutateAsync({
          data: {
            attemptId,
            questionId,
            selectedOption: answer.option ?? null,
            textAnswer: answer.text ?? null,
          },
        }));
      saveQueueRef.current = nextWrite;
      return nextWrite;
    },
    [attemptId, saveMutation],
  );

  const recordQuestionFinished = useCallback(
    async (questionId: string) => {
      if (!attemptId) return;
      const key = `${attemptId}:${questionId}`;
      if (finishedQuestionRef.current === key) return;
      finishedQuestionRef.current = key;
      const startedAt = questionStartedAtRef.current;
      const durationSeconds = startedAt === null
        ? 0
        : Math.min(3600, Math.max(0, Math.round((Date.now() - startedAt) / 1000)));
      try {
        await recordEvent({
          data: {
            attemptId,
            eventType: "question_time",
            questionId,
            durationSeconds,
            details: { phase: "finished" },
          },
        });
      } catch {
        finishedQuestionRef.current = null;
        toast.error(t("exam.progressSaveError"));
      }
    },
    [attemptId, recordEvent, t],
  );

  const finish = useCallback(async () => {
    if (!attemptId || submittedRef.current) return;
    submittedRef.current = true;
    transitionRef.current = true;
    const activeQuestion = questions[index];
    if (activeQuestion) {
      const answer = answersRef.current[activeQuestion.id] ?? {};
      const hasAnswer = answer.option !== undefined || Boolean(answer.text?.trim());
      try {
        if (hasAnswer) await enqueueAnswerSave(activeQuestion.id, answer);
        await saveQueueRef.current;
      } catch {
        submittedRef.current = false;
        transitionRef.current = false;
        return;
      }
      await recordQuestionFinished(activeQuestion.id);
    } else {
      await saveQueueRef.current.catch(() => undefined);
    }
    submitMutation.mutate({ data: { attemptId } });
  }, [attemptId, enqueueAnswerSave, index, questions, recordQuestionFinished, submitMutation]);

  const startQuestion = useCallback(
    async (questionId: string) => {
      if (!attemptId || submittedRef.current) return;
      const key = `${attemptId}:${questionId}`;
      if (startedQuestionRef.current === key) return;
      startedQuestionRef.current = key;
      try {
        const event = await recordEvent({
          data: {
            attemptId,
            eventType: "question_time",
            questionId,
            details: { phase: "started" },
          },
        });
        const parsed = Date.parse(event.occurredAt);
        const startedAt = Number.isFinite(parsed) ? parsed : Date.now();
        questionStartedAtRef.current = startedAt;
        setQuestionStartedAt(startedAt);
      } catch {
        const startedAt = Date.now();
        questionStartedAtRef.current = startedAt;
        setQuestionStartedAt(startedAt);
        toast.error(t("exam.progressSaveError"));
      }
    },
    [attemptId, recordEvent, t],
  );

  const advanceQuestion = useCallback(
    async (automatic = false) => {
      if (!attemptId || submittedRef.current || transitionRef.current || !question) return;
      if (isLast) {
        if (automatic) toast.info(t("exam.questionTimeUp"));
        await finish();
        return;
      }
      transitionRef.current = true;
      setIsAdvancing(true);
      if (automatic) toast.info(t("exam.questionTimeUp"));
      await recordQuestionFinished(question.id);
      setQuestionStartedAt(null);
      questionStartedAtRef.current = null;
      setQuestionRemaining(null);
      setIndex((current) => getNextSequentialQuestionIndex(current, questions.length));
      transitionRef.current = false;
      setIsAdvancing(false);
    }, [attemptId, finish, isLast, question, questions.length, recordQuestionFinished, t],
  );

  const registerViolation = useCallback(
    (eventType: ViolationEvent) => {
      if (!attemptId || submittedRef.current || violationLockRef.current) return;
      violationLockRef.current = true;
      const nextCount = strikeCountRef.current + 1;
      strikeCountRef.current = nextCount;
      setStrikes(nextCount);
      const mustSubmit = shouldAutoSubmitForViolationCount(nextCount);
      setWarning(!mustSubmit);
      void recordEvent({ data: { attemptId, eventType } })
        .catch(() => undefined)
        .finally(() => {
          if (mustSubmit) {
            toast.error(t("exam.tooManyTabSwitches"));
            void finish();
          }
        });
    }, [attemptId, finish, recordEvent, t],
  );

  const registerViolationRef = useRef(registerViolation);
  useEffect(() => {
    registerViolationRef.current = registerViolation;
  }, [registerViolation]);

  const beginExam = async () => {
    setFullscreenError(false);
    setStartPending(true);
    try {
      if (!document.documentElement.requestFullscreen) throw new Error("Fullscreen unavailable");
      await document.documentElement.requestFullscreen();
      setStartRequested(true);
    } catch {
      setFullscreenError(true);
    } finally {
      setStartPending(false);
    }
  };

  const returnToExam = async () => {
    if (!document.fullscreenElement) {
      try {
        if (!document.documentElement.requestFullscreen) throw new Error("Fullscreen unavailable");
        await document.documentElement.requestFullscreen();
      } catch {
        setFullscreenError(true);
        return;
      }
    }
    setFullscreenError(false);
    setWarning(false);
    if (!document.hidden && document.fullscreenElement) violationLockRef.current = false;
  };

  // Restore answers, the active question, and saved violation count once per user attempt.
  useEffect(() => {
    if (!attemptId || !resolvedData || seededForRef.current === attemptId || questionIds.length === 0) return;
    seededForRef.current = attemptId;
    const seeded: AnswerState = {};
    for (const answer of ((resolvedData as any).answers ?? []) as any[]) {
      const value: AnswerState[string] = {};
      if (answer.selected_option !== null && answer.selected_option !== undefined) {
        value.option = answer.selected_option;
      }
      if (answer.text_answer !== null && answer.text_answer !== undefined) value.text = answer.text_answer;
      seeded[answer.question_id] = value;
    }
    answersRef.current = seeded;
    setAnswers(seeded);

    const progress = (resolvedData as any).questionProgress as QuestionProgressEvent | null;
    const restoredIndex = getQuestionIndexFromProgress(questionIds, progress);
    setIndex(restoredIndex);
    const progressPhase = getQuestionProgressPhase(progress?.details);
    const progressStartedAt = getQuestionProgressStartedAt(progress);
    const restoredQuestionId = questionIds[restoredIndex];
    if (progressPhase === "started" && progress?.question_id === restoredQuestionId && progressStartedAt !== null) {
      const key = `${attemptId}:${restoredQuestionId}`;
      startedQuestionRef.current = key;
      questionStartedAtRef.current = progressStartedAt;
      setQuestionStartedAt(progressStartedAt);
    } else {
      startedQuestionRef.current = null;
      questionStartedAtRef.current = null;
      setQuestionStartedAt(null);
    }

    const restoredStrikes = Number((resolvedData as any).violationCount ?? 0);
    strikeCountRef.current = restoredStrikes;
    setStrikes(restoredStrikes);
    setAttemptReadyFor(attemptId);
  }, [attemptId, questionIds, resolvedData]);

  useEffect(() => {
    if (!attemptId || attemptReadyFor !== attemptId || !question) return;
    if (questionStartedAt === null) void startQuestion(question.id);
  }, [attemptId, attemptReadyFor, question, questionStartedAt, startQuestion]);

  useEffect(() => {
    if (!resolvedData || resolvedData.locked || !attemptId) return;
    const attemptStartedAt = Date.parse((resolvedData.attempt as any).started_at ?? "");
    const startedAt = Number.isFinite(attemptStartedAt) ? attemptStartedAt : Date.now();
    const durationMs = ((resolvedData.competition as any).duration_minutes ?? 30) * 60_000;
    const tick = () => setRemaining(Math.max(0, Math.ceil((startedAt + durationMs - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [attemptId, resolvedData]);

  useEffect(() => {
    if (remaining === 0 && attemptId && !submittedRef.current) {
      toast.error(t("exam.timeUp"));
      void finish();
    }
  }, [remaining, attemptId, finish, t]);

  useEffect(() => {
    if (!attemptId || !question || !questionStartedAt || secondsPerQuestion === null) {
      setQuestionRemaining(null);
      return;
    }
    const tick = () => {
      const secondsLeft = getQuestionSecondsRemaining(questionStartedAt, secondsPerQuestion);
      setQuestionRemaining(secondsLeft);
      if (secondsLeft === 0) void advanceQuestion(true);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [advanceQuestion, attemptId, question, questionStartedAt, secondsPerQuestion]);

  useEffect(() => {
    if (!attemptId || attemptReadyFor !== attemptId || !shouldAutoSubmitForViolationCount(strikes)) return;
    toast.error(t("exam.tooManyTabSwitches"));
    void finish();
  }, [attemptId, attemptReadyFor, finish, strikes, t]);

  useEffect(() => {
    if (!attemptId) return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        registerViolationRef.current("tab_hidden");
      } else if (document.fullscreenElement) {
        violationLockRef.current = false;
      }
    };
    const onBlur = () => registerViolationRef.current("window_blur");
    const onFocus = () => {
      if (!document.hidden && document.fullscreenElement) violationLockRef.current = false;
    };
    const onFullscreenChange = () => {
      if (document.fullscreenElement) {
        if (!document.hidden) violationLockRef.current = false;
      } else {
        registerViolationRef.current("fullscreen_exit");
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, [attemptId]);

  useEffect(() => {
    if (!attemptId) return;
    const blockContext = (event: Event) => event.preventDefault();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (submittedRef.current) return;
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    document.addEventListener("contextmenu", blockContext);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      document.removeEventListener("contextmenu", blockContext);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [attemptId]);

  useEffect(() => () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (resolvedData?.locked && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
  }, [resolvedData]);

  const persist = (questionId: string, patch: { option?: number; text?: string }) => {
    const merged = { ...(answersRef.current[questionId] ?? {}), ...patch };
    const updatedAnswers = { ...answersRef.current, [questionId]: merged };
    answersRef.current = updatedAnswers;
    setAnswers(updatedAnswers);
    void enqueueAnswerSave(questionId, merged).catch(() => undefined);
  };

  if (!startRequested) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <PageHeader title={t("exam.startHeading")} subtitle={t("exam.startDescription")} />
        {fullscreenError && (
          <p role="alert" className="mb-4 text-sm text-destructive">{t("exam.fullscreenError")}</p>
        )}
        <Button variant="gold" size="lg" disabled={authLoading || startPending} onClick={() => void beginExam()}>
          {startPending ? <Loader2 className="animate-spin" /> : <Maximize />}
          {t("exam.startExam")}
        </Button>
      </div>
    );
  }

  if (authLoading || !user?.id || isLoading || isFetching) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-24 text-muted-foreground">
        <Loader2 className="size-8 animate-spin text-primary" />
        <p>{t("exam.preparing")}</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="mx-auto max-w-xl px-4 py-20 text-center">
        <p className="mb-5 text-destructive">{t("exam.loadError")}</p>
        <Button variant="gold" onClick={() => void refetch()}>{t("exam.retry")}</Button>
      </div>
    );
  }
  if (!data) return null;

  if (data.locked) {
    return (
      <div className="mx-auto max-w-xl px-4 py-20 text-center">
        <PageHeader title={t("exam.attemptUsedTitle")} subtitle={t("exam.attemptUsedSubtitle")} />
        <Button variant="gold" onClick={() => navigate({ to: "/dashboard" })}>
          {t("exam.backToDashboard")}
        </Button>
      </div>
    );
  }

  if (questions.length === 0) {
    return (
      <div className="mx-auto max-w-xl px-4 py-20 text-center">
        <PageHeader title={t("exam.noQuestionsTitle")} subtitle={t("exam.noQuestionsSubtitle")} />
        <Button variant="gold" onClick={() => navigate({ to: "/dashboard" })}>
          {t("exam.backToDashboard")}
        </Button>
      </div>
    );
  }
  if (!question) return null;

  const answeredCount = questions.filter((item) => {
    const answer = answers[item.id];
    return answer && (answer.option !== undefined || (answer.text ?? "").trim().length > 0);
  }).length;
  const minutes = remaining !== null ? Math.floor(remaining / 60) : 0;
  const seconds = remaining !== null ? remaining % 60 : 0;

  return (
    <div
      className="mx-auto max-w-3xl px-4 py-6 select-none"
      onCopy={(event) => event.preventDefault()}
      onCut={(event) => event.preventDefault()}
      onPaste={(event) => event.preventDefault()}
    >
      {warning && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-destructive/95 px-6 text-center text-destructive-foreground">
          <ShieldAlert className="size-14" />
          <h2 className="font-display text-2xl font-bold">{t("exam.warningTitle")}</h2>
          <p className="max-w-md text-sm opacity-90">
            {t("exam.strikeCount", { current: Math.min(strikes, MAX_EXAM_VIOLATIONS), maximum: MAX_EXAM_VIOLATIONS })}
          </p>
          {fullscreenError && <p role="alert" className="text-sm">{t("exam.fullscreenError")}</p>}
          <Button variant="gold" size="lg" onClick={() => void returnToExam()}>
            {t("exam.returnToExam")}
          </Button>
        </div>
      )}

      <div className="sticky top-0 z-20 -mx-4 mb-6 border-b bg-background/95 px-4 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display truncate font-semibold text-primary">
              {(data.competition as any).title}
            </h1>
            <p className="text-xs text-muted-foreground">
              {saveMutation.isPending
                ? t("exam.saving")
                : t("exam.answered", { answered: answeredCount, total: questions.length })}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {questionRemaining !== null && (
              <Badge variant="outline" className="font-mono">
                {t("exam.questionTimer", { seconds: questionRemaining })}
              </Badge>
            )}
            <Badge className="bg-gradient-gold text-accent-foreground font-mono text-base">
              {String(minutes).padStart(2, "0")}:{String(seconds).padStart(2, "0")}
            </Badge>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-secondary">
            <div
              className="bg-gradient-gold h-full rounded-full transition-all duration-300"
              style={{ width: `${((safeIndex + 1) / questions.length) * 100}%` }}
            />
          </div>
          <span className="shrink-0 text-xs font-medium text-muted-foreground">
            {t("exam.question", { current: safeIndex + 1, total: questions.length })}
          </span>
        </div>
      </div>

      <Card className="shadow-elegant">
        <CardContent className="space-y-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <p className="font-medium text-foreground">{safeIndex + 1}. {question.prompt}</p>
            <Badge variant="secondary" className="shrink-0">
              {t("exam.marks", { value: question.marks })}
            </Badge>
          </div>

          {question.q_type === "mcq" ? (
            <div className="grid gap-2">
              {((question.options ?? []) as string[]).map((option, optionIndex) => (
                <label
                  key={optionIndex}
                  className="hover:border-gold flex cursor-pointer items-center gap-3 rounded-md border p-3 text-sm transition-colors"
                >
                  <input
                    type="radio"
                    name={question.id}
                    checked={answers[question.id]?.option === optionIndex}
                    onChange={() => persist(question.id, { option: optionIndex })}
                  />
                  {option}
                </label>
              ))}
            </div>
          ) : (
            <Textarea
              rows={question.q_type === "written" ? 10 : 4}
              value={answers[question.id]?.text ?? ""}
              maxLength={20000}
              onCopy={(event) => event.preventDefault()}
              onCut={(event) => event.preventDefault()}
              onPaste={(event) => event.preventDefault()}
              placeholder={question.word_limit
                ? t("exam.wordLimit", { limit: question.word_limit })
                : t("exam.yourAnswer")}
              onChange={(event) => persist(question.id, { text: event.target.value })}
            />
          )}
        </CardContent>
      </Card>

      <div className="mt-6 flex justify-end">
        {isLast ? (
          <Button variant="gold" size="lg" disabled={submitMutation.isPending || isAdvancing} onClick={() => void finish()}>
            {submitMutation.isPending ? <Loader2 className="animate-spin" /> : null} {t("exam.submitExam")}
          </Button>
        ) : (
          <Button variant="gold" disabled={isAdvancing || submitMutation.isPending} onClick={() => void advanceQuestion()}>
            {isAdvancing ? <Loader2 className="animate-spin" /> : null} {t("exam.next")} <ChevronRight />
          </Button>
        )}
      </div>

      <p className="mt-6 flex items-center justify-center gap-2 text-center text-xs text-muted-foreground">
        <AlertTriangle className="size-3.5" /> {t("exam.antiCheatNotice")}
      </p>
    </div>
  );
}
