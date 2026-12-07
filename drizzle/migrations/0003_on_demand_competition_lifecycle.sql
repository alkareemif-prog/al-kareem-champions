CREATE OR REPLACE FUNCTION public.process_competition_lifecycle()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  competition_row record;
  round_row record;
  final_round record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('public.process_competition_lifecycle'));

  FOR competition_row IN
    SELECT c.id, c.title, c.results_published, c.reg_start, c.reg_end
    FROM public.competitions c
    WHERE c.status NOT IN ('closed', 'draft')
      AND EXISTS (SELECT 1 FROM public.competition_rounds r WHERE r.competition_id = c.id)
  LOOP
    SELECT r.id, r.end_at, r.result_publish_at
      INTO final_round
      FROM public.competition_rounds r
      WHERE r.competition_id = competition_row.id
      ORDER BY r.round_number DESC
      LIMIT 1;

    UPDATE public.competitions c
      SET status = CASE
        WHEN now() < c.reg_start THEN 'upcoming'
        WHEN now() <= c.reg_end THEN 'registration_open'
        WHEN now() < final_round.result_publish_at
          OR EXISTS (
            SELECT 1 FROM public.exam_attempts pending_attempt
            WHERE pending_attempt.competition_id = c.id
              AND pending_attempt.round_id = final_round.id
              AND pending_attempt.status = 'submitted'
          ) THEN 'ongoing'
        ELSE 'completed'
      END
      WHERE c.id = competition_row.id;

    FOR round_row IN
      SELECT r.id, r.competition_id, r.round_number, r.result_publish_at, r.pass_mark, r.pass_mark_type, r.exam_type
      FROM public.competition_rounds r
      WHERE r.competition_id = competition_row.id AND r.result_publish_at <= now()
      ORDER BY r.round_number
    LOOP
      INSERT INTO public.round_qualifications (
        competition_id, round_id, next_round_id, user_id, status, score, reason
      )
      SELECT
        round_row.competition_id,
        round_row.id,
        next_round.id,
        registration.user_id,
        CASE
          WHEN attempt.id IS NULL THEN 'disqualified'
          WHEN round_row.pass_mark_type = 'percentage'
            AND (CASE WHEN totals.maximum_score > 0 THEN score.score_value / totals.maximum_score * 100 ELSE 0 END) >= round_row.pass_mark THEN 'qualified'
          WHEN round_row.pass_mark_type = 'score' AND score.score_value >= round_row.pass_mark THEN 'qualified'
          ELSE 'disqualified'
        END,
        score.score_value,
        CASE
          WHEN attempt.id IS NULL THEN 'missed'
          WHEN round_row.pass_mark_type = 'percentage'
            AND (CASE WHEN totals.maximum_score > 0 THEN score.score_value / totals.maximum_score * 100 ELSE 0 END) >= round_row.pass_mark THEN 'qualified'
          WHEN round_row.pass_mark_type = 'score' AND score.score_value >= round_row.pass_mark THEN 'qualified'
          ELSE 'below_pass_mark'
        END
      FROM public.competition_registrations registration
      LEFT JOIN public.exam_attempts attempt
        ON attempt.competition_id = round_row.competition_id
        AND attempt.round_id = round_row.id
        AND attempt.user_id = registration.user_id
        AND attempt.status <> 'in_progress'
      LEFT JOIN public.competition_rounds next_round
        ON next_round.competition_id = round_row.competition_id
        AND next_round.round_number = round_row.round_number + 1
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN attempt.id IS NULL THEN NULL::numeric
          WHEN round_row.exam_type = 'mcq' THEN attempt.auto_score
          ELSE attempt.total_score
        END AS score_value
      ) score
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(question.marks), 0) AS maximum_score
        FROM public.questions question
        WHERE question.competition_id = round_row.competition_id
          AND question.round_id = round_row.id
          AND (round_row.exam_type <> 'mcq' OR question.q_type = 'mcq')
      ) totals
      WHERE registration.competition_id = round_row.competition_id
        AND registration.status = 'approved'
        AND (attempt.id IS NULL OR round_row.exam_type = 'mcq' OR attempt.status = 'evaluated')
      ON CONFLICT (round_id, user_id) DO UPDATE SET
        next_round_id = EXCLUDED.next_round_id,
        status = EXCLUDED.status,
        score = EXCLUDED.score,
        reason = EXCLUDED.reason,
        processed_at = now()
      WHERE public.round_qualifications.next_round_id IS DISTINCT FROM EXCLUDED.next_round_id
        OR public.round_qualifications.status IS DISTINCT FROM EXCLUDED.status
        OR public.round_qualifications.score IS DISTINCT FROM EXCLUDED.score
        OR public.round_qualifications.reason IS DISTINCT FROM EXCLUDED.reason;
    END LOOP;

    IF NOT competition_row.results_published
      AND now() >= final_round.result_publish_at
      AND NOT EXISTS (
        SELECT 1 FROM public.exam_attempts pending_attempt
        WHERE pending_attempt.competition_id = competition_row.id
          AND pending_attempt.round_id = final_round.id
          AND pending_attempt.status = 'submitted'
      ) THEN
      WITH ranked AS (
        SELECT attempt.id,
          row_number() OVER (
            ORDER BY attempt.total_score DESC, attempt.submitted_at ASC NULLS LAST, attempt.id
          ) AS final_rank
        FROM public.exam_attempts attempt
        WHERE attempt.competition_id = competition_row.id
          AND attempt.round_id = final_round.id
          AND attempt.status <> 'in_progress'
      )
      UPDATE public.exam_attempts attempt SET rank = ranked.final_rank
      FROM ranked WHERE ranked.id = attempt.id;

      INSERT INTO public.certificates (
        user_id, competition_id, registration_number, participant_name, competition_title,
        score, rank, verification_code
      )
      SELECT attempt.user_id, competition_row.id,
        COALESCE(profile.registration_number, 'N/A'),
        COALESCE(profile.full_name_en, profile.full_name_bn, 'Participant'),
        competition_row.title, attempt.total_score, attempt.rank,
        'AKIF-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
      FROM public.exam_attempts attempt
      JOIN public.profiles profile ON profile.id = attempt.user_id
      WHERE attempt.competition_id = competition_row.id
        AND attempt.round_id = final_round.id
        AND attempt.status <> 'in_progress'
      ON CONFLICT (user_id, competition_id) DO UPDATE SET
        participant_name = EXCLUDED.participant_name,
        competition_title = EXCLUDED.competition_title,
        score = EXCLUDED.score,
        rank = EXCLUDED.rank;

      UPDATE public.competitions
      SET results_published = true, status = 'completed'
      WHERE id = competition_row.id;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.process_competition_lifecycle() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_competition_lifecycle() TO anon, authenticated, service_role;