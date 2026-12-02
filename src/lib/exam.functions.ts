import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const idSchema = z.object({ competitionId: z.string().uuid() });

/** Starts (or resumes) the single allowed attempt and returns the paper without answer keys. */
export const startAttempt = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => idSchema.parse(data))
  .handler(async ({ data, context }) => {
    const supabase = context.supabase;
    const { data: comp, error: compError } = await supabase
      .from("competitions")
      .select(
        "id, title, duration_minutes, seconds_per_question, exam_start, exam_end, status, negative_marking",
      )
      .eq("id", data.competitionId)
      .maybeSingle();
    if (compError) throw new Error(compError.message);
    if (!comp) throw new Error("Competition not found");

    const { data: existing } = await supabase
      .from("exam_attempts")
      .select("*")
      .eq("competition_id", comp.id)
      .eq("user_id", context.userId)
      .maybeSingle();

    if (existing && existing.status !== "in_progress") {
      return { locked: true as const, attempt: existing, competition: comp, questions: [], answers: [] };
    }

    let attempt = existing;
    let newlyCreated = false;
    if (!attempt) {
      const { data: created, error } = await supabase
        .from("exam_attempts")
        .insert({ competition_id: comp.id, user_id: context.userId })
        .select("*")
        .single();
      if (error) throw new Error(error.message);
      attempt = created;
      newlyCreated = true;
    }
    if (!attempt) throw new Error("Unable to start this attempt");
    const activeAttempt = attempt;

    // Questions are RLS-restricted to staff, so read them server-side with the
    // privileged client — the caller is already authenticated above and we only
    // project exam-safe columns (never correct_option).
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: questions, error: qError } = await supabaseAdmin
      .from("questions")
      .select("id, q_type, prompt, options, marks, word_limit, position")
      .eq("competition_id", comp.id)
      .order("position", { ascending: true });
    if (qError) throw new Error(qError.message);


    const { data: answers } = await supabase
      .from("answers")
      .select("question_id, selected_option, text_answer")
      .eq("attempt_id", activeAttempt.id);

    const [progressResult, violationsResult] = await Promise.all([
      supabase
        .from("proctoring_logs")
        .select("question_id, occurred_at, details")
        .eq("attempt_id", activeAttempt.id)
        .eq("user_id", context.userId)
        .eq("event_type", "question_time")
        .order("occurred_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from("proctoring_logs")
        .select("event_type")
        .eq("attempt_id", activeAttempt.id)
        .eq("user_id", context.userId)
        .in("event_type", ["camera_interrupted", "tab_hidden", "window_blur", "fullscreen_exit"]),
    ]);
    if (progressResult.error) throw new Error(progressResult.error.message);
    if (violationsResult.error) throw new Error(violationsResult.error.message);

    return {
      locked: false as const,
      attempt: activeAttempt,
      competition: comp,
      questions: questions ?? [],
      answers: answers ?? [],
      questionProgress: progressResult.data,
      violationCount: violationsResult.data?.length ?? 0,
      newlyCreated,
    };
  });

export const recordProctoringEvent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        attemptId: z.string().uuid(),
        eventType: z.enum([
          "camera_consent",
          "camera_snapshot",
          "camera_interrupted",
          "tab_hidden",
          "window_blur",
          "fullscreen_exit",
          "question_time",
          "exam_started",
          "exam_submitted",
        ]),
        questionId: z.string().uuid().optional(),
        durationSeconds: z.number().int().min(0).max(3600).optional(),
        details: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { data: attempt, error: attemptError } = await context.supabase
      .from("exam_attempts")
      .select("id, competition_id, user_id, status")
      .eq("id", data.attemptId)
      .maybeSingle();
    if (attemptError) throw new Error(attemptError.message);
    if (!attempt || attempt.user_id !== context.userId) throw new Error("Attempt not found");
    if (attempt.status !== "in_progress") throw new Error("This attempt is already submitted");

    if (data.eventType === "question_time" && !data.questionId) {
      throw new Error("A question is required for timing events");
    }
    if (data.questionId) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: question, error: questionError } = await supabaseAdmin
        .from("questions")
        .select("id")
        .eq("id", data.questionId)
        .eq("competition_id", attempt.competition_id)
        .maybeSingle();
      if (questionError) throw new Error(questionError.message);
      if (!question) throw new Error("Question not found for this competition");
    }

    const { data: event, error } = await context.supabase
      .from("proctoring_logs")
      .insert({
        attempt_id: attempt.id,
        user_id: context.userId,
        event_type: data.eventType,
        question_id: data.questionId ?? null,
        duration_seconds: data.durationSeconds ?? null,
        details: data.details ?? {},
      })
      .select("occurred_at")
      .single();
    if (error) throw new Error(error.message);
    return { occurredAt: event.occurred_at };
  });

export const saveAnswer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        attemptId: z.string().uuid(),
        questionId: z.string().uuid(),
        selectedOption: z.number().int().min(0).max(3).nullable().optional(),
        textAnswer: z.string().max(20000).nullable().optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { data: attempt } = await context.supabase
      .from("exam_attempts")
      .select("id, status, user_id")
      .eq("id", data.attemptId)
      .maybeSingle();
    if (!attempt || attempt.user_id !== context.userId) throw new Error("Attempt not found");
    if (attempt.status !== "in_progress") throw new Error("This attempt is already submitted");

    const { error } = await context.supabase.from("answers").upsert(
      {
        attempt_id: data.attemptId,
        question_id: data.questionId,
        selected_option: data.selectedOption ?? null,
        text_answer: data.textAnswer ?? null,
      },
      { onConflict: "attempt_id,question_id" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const submitAttempt = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ attemptId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const supabase = context.supabase;
    const { data: attempt } = await supabase
      .from("exam_attempts")
      .select("id, user_id, competition_id, status")
      .eq("id", data.attemptId)
      .maybeSingle();
    if (!attempt || attempt.user_id !== context.userId) throw new Error("Attempt not found");
    if (attempt.status !== "in_progress") return { alreadySubmitted: true, autoScore: 0 };

    const { data: comp } = await supabase
      .from("competitions")
      .select("negative_marking, negative_mark_value")
      .eq("id", attempt.competition_id)
      .single();

    // Answer keys are staff-only under RLS; grade with the privileged client.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: questions } = await supabaseAdmin
      .from("questions")
      .select("id, q_type, correct_option, marks")
      .eq("competition_id", attempt.competition_id);


    const { data: answers } = await supabase
      .from("answers")
      .select("id, question_id, selected_option, text_answer")
      .eq("attempt_id", attempt.id);

    let autoScore = 0;
    let needsReview = false;
    for (const q of questions ?? []) {
      const answer = (answers ?? []).find((a) => a.question_id === q.id);
      if (q.q_type === "mcq") {
        if (!answer || answer.selected_option === null) continue;
        if (answer.selected_option === q.correct_option) {
          autoScore += Number(q.marks);
        } else if (comp?.negative_marking) {
          autoScore -= Number(comp.negative_mark_value ?? 0);
        }
        if (answer) {
          await supabase
            .from("answers")
            .update({
              awarded_marks: answer.selected_option === q.correct_option ? Number(q.marks) : 0,
            })
            .eq("id", answer.id);
        }
      } else if (answer) {
        needsReview = true;
        await supabase.from("answers").update({ needs_review: true }).eq("id", answer.id);
      }
    }
    autoScore = Math.max(0, autoScore);

    const { error } = await supabase
      .from("exam_attempts")
      .update({
        status: needsReview ? "submitted" : "evaluated",
        submitted_at: new Date().toISOString(),
        auto_score: autoScore,
        total_score: autoScore,
      })
      .eq("id", attempt.id);
    if (error) throw new Error(error.message);

    const { error: logError } = await supabase.from("proctoring_logs").insert({
      attempt_id: attempt.id,
      user_id: context.userId,
      event_type: "exam_submitted",
      details: { needsReview },
    });
    if (logError) console.error("Could not record exam submission event", logError);

    return { alreadySubmitted: false, autoScore, needsReview };
  });