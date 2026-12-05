ALTER TABLE public.competitions
  ADD COLUMN rules text,
  ADD COLUMN fee_type text NOT NULL DEFAULT 'free',
  ADD COLUMN entry_fee numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN payment_instructions text;

ALTER TABLE public.competitions
  ADD CONSTRAINT competitions_fee_type_check CHECK (fee_type IN ('free', 'paid')),
  ADD CONSTRAINT competitions_entry_fee_check CHECK ((fee_type = 'free' AND entry_fee = 0) OR (fee_type = 'paid' AND entry_fee > 0));

CREATE TABLE public.competition_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES public.competitions(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number > 0),
  title text NOT NULL,
  exam_type text NOT NULL CHECK (exam_type IN ('mcq', 'written')),
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  result_publish_at timestamptz NOT NULL,
  pass_mark numeric NOT NULL DEFAULT 0 CHECK (pass_mark >= 0),
  pass_mark_type text NOT NULL DEFAULT 'score' CHECK (pass_mark_type IN ('score', 'percentage')),
  duration_minutes integer NOT NULL DEFAULT 30 CHECK (duration_minutes > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT competition_rounds_time_order_check CHECK (end_at > start_at AND result_publish_at >= end_at),
  CONSTRAINT competition_rounds_percent_check CHECK (pass_mark_type <> 'percentage' OR pass_mark <= 100),
  UNIQUE (competition_id, round_number)
);
GRANT SELECT ON public.competition_rounds TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.competition_rounds TO authenticated;
GRANT ALL ON public.competition_rounds TO service_role;
ALTER TABLE public.competition_rounds ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read scheduled competition rounds" ON public.competition_rounds FOR SELECT TO anon, authenticated USING (
  public.is_admin(auth.uid()) OR EXISTS (
    SELECT 1 FROM public.competitions c
    WHERE c.id = competition_id AND c.status IN ('published', 'upcoming', 'registration_open', 'ongoing', 'completed')
  )
);
CREATE POLICY "Admins manage competition rounds" ON public.competition_rounds FOR ALL TO authenticated USING (public.is_admin(auth.uid())) WITH CHECK (public.is_admin(auth.uid()));
CREATE TRIGGER competition_rounds_updated_at BEFORE UPDATE ON public.competition_rounds FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.competition_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES public.competitions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (competition_id, user_id)
);
GRANT SELECT, INSERT, UPDATE ON public.competition_registrations TO authenticated;
GRANT ALL ON public.competition_registrations TO service_role;
ALTER TABLE public.competition_registrations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Participants read own competition registrations" ON public.competition_registrations FOR SELECT TO authenticated USING (user_id = auth.uid() OR public.is_admin(auth.uid()));
CREATE TRIGGER competition_registrations_updated_at BEFORE UPDATE ON public.competition_registrations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.competition_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES public.competitions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  payment_method text NOT NULL CHECK (payment_method IN ('bkash', 'nagad', 'rocket')),
  sender_number text NOT NULL,
  transaction_id text NOT NULL UNIQUE,
  amount numeric(10,2) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (competition_id, user_id)
);
GRANT SELECT, INSERT, UPDATE ON public.competition_payments TO authenticated;
GRANT ALL ON public.competition_payments TO service_role;
ALTER TABLE public.competition_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Participants read own competition payments" ON public.competition_payments FOR SELECT TO authenticated USING (user_id = auth.uid() OR public.is_admin(auth.uid()));
CREATE POLICY "Admins update competition payments" ON public.competition_payments FOR UPDATE TO authenticated USING (public.is_admin(auth.uid())) WITH CHECK (public.is_admin(auth.uid()));
CREATE TRIGGER competition_payments_updated_at BEFORE UPDATE ON public.competition_payments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.round_qualifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES public.competitions(id) ON DELETE CASCADE,
  round_id uuid NOT NULL REFERENCES public.competition_rounds(id) ON DELETE CASCADE,
  next_round_id uuid REFERENCES public.competition_rounds(id) ON DELETE SET NULL,
  user_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('qualified', 'disqualified')),
  score numeric,
  reason text NOT NULL CHECK (reason IN ('qualified', 'below_pass_mark', 'missed')),
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, user_id)
);
GRANT SELECT ON public.round_qualifications TO authenticated;
GRANT ALL ON public.round_qualifications TO service_role;
ALTER TABLE public.round_qualifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Participants read own round qualifications" ON public.round_qualifications FOR SELECT TO authenticated USING (user_id = auth.uid() OR public.is_admin(auth.uid()));

ALTER TABLE public.questions
  ADD COLUMN round_id uuid REFERENCES public.competition_rounds(id) ON DELETE SET NULL;
CREATE INDEX questions_competition_round_position_idx ON public.questions (competition_id, round_id, position);

ALTER TABLE public.exam_attempts
  DROP CONSTRAINT exam_attempts_competition_id_user_id_key,
  ADD COLUMN round_id uuid REFERENCES public.competition_rounds(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX exam_attempts_legacy_competition_user_unique ON public.exam_attempts (competition_id, user_id) WHERE round_id IS NULL;
CREATE UNIQUE INDEX exam_attempts_round_competition_user_unique ON public.exam_attempts (competition_id, user_id, round_id) WHERE round_id IS NOT NULL;

DROP POLICY "Public read published competitions" ON public.competitions;
CREATE POLICY "Public read scheduled competitions" ON public.competitions FOR SELECT TO anon, authenticated USING (
  status IN ('published', 'upcoming', 'registration_open', 'ongoing', 'completed')
);
CREATE UNIQUE INDEX competitions_one_active_idx ON public.competitions ((status)) WHERE status IN ('upcoming', 'registration_open', 'ongoing');

CREATE OR REPLACE FUNCTION public.create_competition_bundle(payload jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  competition_id uuid;
  round_payload jsonb;
  round_position integer := 0;
  fee_kind text;
  fee_amount numeric(10,2);
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Not authorised';
  END IF;
  IF jsonb_typeof(payload->'rounds') <> 'array' OR jsonb_array_length(payload->'rounds') < 1 THEN
    RAISE EXCEPTION 'At least one competition round is required';
  END IF;
  IF EXISTS (SELECT 1 FROM public.competitions WHERE status IN ('upcoming', 'registration_open', 'ongoing')) THEN
    RAISE EXCEPTION 'Complete or archive the current competition before creating a new one';
  END IF;
  IF NULLIF(payload->>'reg_start', '') IS NULL OR NULLIF(payload->>'reg_end', '') IS NULL THEN
    RAISE EXCEPTION 'Registration start and end times are required';
  END IF;
  IF (payload->>'reg_end')::timestamptz <= (payload->>'reg_start')::timestamptz THEN
    RAISE EXCEPTION 'Registration end must be after registration start';
  END IF;
  fee_kind := COALESCE(payload->>'fee_type', 'free');
  fee_amount := COALESCE(NULLIF(payload->>'entry_fee', '')::numeric, 0);
  IF fee_kind NOT IN ('free', 'paid') OR (fee_kind = 'free' AND fee_amount <> 0) OR (fee_kind = 'paid' AND fee_amount <= 0) THEN
    RAISE EXCEPTION 'Entry fee does not match the selected fee type';
  END IF;
  IF fee_kind = 'paid' AND NULLIF(trim(payload->>'payment_instructions'), '') IS NULL THEN
    RAISE EXCEPTION 'Payment instructions are required for paid competitions';
  END IF;

  INSERT INTO public.competitions (
    title, description, rules, comp_type, category, reg_start, reg_end,
    duration_minutes, seconds_per_question, negative_marking, negative_mark_value,
    status, fee_type, entry_fee, payment_instructions, created_by
  ) VALUES (
    trim(payload->>'title'), NULLIF(payload->>'description', ''), NULLIF(payload->>'rules', ''),
    COALESCE(payload->>'comp_type', 'mcq'), NULLIF(payload->>'category', ''),
    (payload->>'reg_start')::timestamptz, (payload->>'reg_end')::timestamptz,
    COALESCE(NULLIF(payload->>'duration_minutes', '')::integer, 30),
    NULLIF(payload->>'seconds_per_question', '')::integer,
    COALESCE((payload->>'negative_marking')::boolean, false),
    COALESCE(NULLIF(payload->>'negative_mark_value', '')::numeric, 0.25),
    'upcoming', fee_kind, fee_amount, NULLIF(payload->>'payment_instructions', ''), auth.uid()
  ) RETURNING id INTO competition_id;

  FOR round_payload IN SELECT value FROM jsonb_array_elements(payload->'rounds') AS rounds(value) LOOP
    round_position := round_position + 1;
    INSERT INTO public.competition_rounds (
      competition_id, round_number, title, exam_type, start_at, end_at,
      result_publish_at, pass_mark, pass_mark_type, duration_minutes
    ) VALUES (
      competition_id, round_position, trim(round_payload->>'title'),
      round_payload->>'exam_type', (round_payload->>'start_at')::timestamptz,
      (round_payload->>'end_at')::timestamptz, (round_payload->>'result_publish_at')::timestamptz,
      (round_payload->>'pass_mark')::numeric, COALESCE(round_payload->>'pass_mark_type', 'score'),
      COALESCE(NULLIF(round_payload->>'duration_minutes', '')::integer, 30)
    );
  END LOOP;
  RETURN competition_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_competition_bundle(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_competition_bundle(jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.register_competition(
  _competition_id uuid,
  _payment_method text,
  _sender_number text,
  _transaction_id text,
  _amount numeric
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_user_id uuid := auth.uid();
  competition_row public.competitions%ROWTYPE;
  existing_status text;
BEGIN
  IF current_user_id IS NULL THEN RAISE EXCEPTION 'Sign in to register'; END IF;
  SELECT * INTO competition_row FROM public.competitions WHERE id = _competition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Competition not found'; END IF;
  IF competition_row.reg_start IS NULL OR competition_row.reg_end IS NULL OR now() < competition_row.reg_start OR now() > competition_row.reg_end THEN
    RAISE EXCEPTION 'Registration is not open';
  END IF;
  SELECT status INTO existing_status FROM public.competition_registrations
    WHERE competition_id = _competition_id AND user_id = current_user_id;
  IF existing_status = 'approved' THEN RETURN 'approved'; END IF;

  IF competition_row.fee_type = 'free' THEN
    INSERT INTO public.competition_registrations (competition_id, user_id, status)
    VALUES (_competition_id, current_user_id, 'approved')
    ON CONFLICT (competition_id, user_id) DO UPDATE SET status = 'approved', updated_at = now();
    RETURN 'approved';
  END IF;

  IF _payment_method NOT IN ('bkash', 'nagad', 'rocket')
    OR NULLIF(trim(_sender_number), '') IS NULL
    OR NULLIF(trim(_transaction_id), '') IS NULL
    OR _amount IS DISTINCT FROM competition_row.entry_fee THEN
    RAISE EXCEPTION 'Complete the payment details and enter the exact competition fee';
  END IF;
  INSERT INTO public.competition_registrations (competition_id, user_id, status)
  VALUES (_competition_id, current_user_id, 'pending_payment')
  ON CONFLICT (competition_id, user_id) DO UPDATE SET status = 'pending_payment', updated_at = now();
  INSERT INTO public.competition_payments (competition_id, user_id, payment_method, sender_number, transaction_id, amount, status)
  VALUES (_competition_id, current_user_id, _payment_method, trim(_sender_number), trim(_transaction_id), _amount, 'pending')
  ON CONFLICT (competition_id, user_id) DO UPDATE SET
    payment_method = EXCLUDED.payment_method,
    sender_number = EXCLUDED.sender_number,
    transaction_id = EXCLUDED.transaction_id,
    amount = EXCLUDED.amount,
    status = 'pending',
    reviewed_by = NULL,
    reviewed_at = NULL,
    review_note = NULL,
    updated_at = now();
  RETURN 'pending_payment';
END;
$$;
REVOKE ALL ON FUNCTION public.register_competition(uuid, text, text, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_competition(uuid, text, text, text, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_competition_payment(_payment_id uuid, _approve boolean, _review_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  payment_row public.competition_payments%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Not authorised'; END IF;
  SELECT * INTO payment_row FROM public.competition_payments WHERE id = _payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF payment_row.status <> 'pending' THEN RAISE EXCEPTION 'This payment has already been reviewed'; END IF;
  UPDATE public.competition_payments
    SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END,
        reviewed_by = auth.uid(), reviewed_at = now(), review_note = NULLIF(_review_note, '')
    WHERE id = _payment_id;
  UPDATE public.competition_registrations
    SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, updated_at = now()
    WHERE competition_id = payment_row.competition_id AND user_id = payment_row.user_id;
END;
$$;
REVOKE ALL ON FUNCTION public.review_competition_payment(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_competition_payment(uuid, boolean, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.validate_exam_attempt_round_access()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  round_row public.competition_rounds%ROWTYPE;
  registration_status text;
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW.round_id IS NOT DISTINCT FROM OLD.round_id
    AND NEW.competition_id = OLD.competition_id
    AND NEW.user_id = OLD.user_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.round_id IS NOT NULL AND NEW.round_id IS NULL
    AND auth.uid() = OLD.user_id AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Round access cannot be removed from an active attempt';
  END IF;
  IF NEW.round_id IS NULL THEN RETURN NEW; END IF;
  IF auth.uid() IS NULL OR (auth.uid() <> NEW.user_id AND NOT public.is_admin(auth.uid())) THEN
    RAISE EXCEPTION 'Not authorised to start this attempt';
  END IF;
  IF public.is_admin(auth.uid()) THEN RETURN NEW; END IF;

  SELECT * INTO round_row FROM public.competition_rounds
    WHERE id = NEW.round_id AND competition_id = NEW.competition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Round not found for this competition'; END IF;
  IF now() < round_row.start_at OR now() > round_row.end_at THEN RAISE EXCEPTION 'This round is not open'; END IF;
  SELECT status INTO registration_status FROM public.competition_registrations
    WHERE competition_id = NEW.competition_id AND user_id = NEW.user_id;
  IF registration_status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Registration or payment approval is required'; END IF;
  IF round_row.round_number > 1 AND NOT EXISTS (
    SELECT 1 FROM public.competition_rounds previous_round
    JOIN public.round_qualifications qualification ON qualification.round_id = previous_round.id
    WHERE previous_round.competition_id = NEW.competition_id
      AND previous_round.round_number = round_row.round_number - 1
      AND qualification.user_id = NEW.user_id
      AND qualification.status = 'qualified'
  ) THEN
    RAISE EXCEPTION 'Qualification from the previous round is required';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.validate_exam_attempt_round_access() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER exam_attempts_validate_round_access BEFORE INSERT OR UPDATE OF round_id, competition_id, user_id ON public.exam_attempts FOR EACH ROW EXECUTE FUNCTION public.validate_exam_attempt_round_access();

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
        WHEN now() < final_round.result_publish_at THEN 'ongoing'
        ELSE 'completed'
      END
      WHERE c.id = competition_row.id;

    FOR round_row IN
      SELECT r.id, r.competition_id, r.round_number, r.result_publish_at, r.pass_mark, r.pass_mark_type
      FROM public.competition_rounds r
      WHERE r.competition_id = competition_row.id AND r.result_publish_at <= now()
      ORDER BY r.round_number
    LOOP
      INSERT INTO public.round_qualifications (competition_id, round_id, next_round_id, user_id, status, score, reason)
      SELECT
        round_row.competition_id,
        round_row.id,
        next_round.id,
        registration.user_id,
        CASE
          WHEN attempt.id IS NULL THEN 'disqualified'
          WHEN round_row.pass_mark_type = 'percentage'
            AND (CASE WHEN totals.maximum_score > 0 THEN attempt.total_score / totals.maximum_score * 100 ELSE 0 END) >= round_row.pass_mark THEN 'qualified'
          WHEN round_row.pass_mark_type = 'score' AND attempt.total_score >= round_row.pass_mark THEN 'qualified'
          ELSE 'disqualified'
        END,
        attempt.total_score,
        CASE
          WHEN attempt.id IS NULL THEN 'missed'
          WHEN round_row.pass_mark_type = 'percentage'
            AND (CASE WHEN totals.maximum_score > 0 THEN attempt.total_score / totals.maximum_score * 100 ELSE 0 END) >= round_row.pass_mark THEN 'qualified'
          WHEN round_row.pass_mark_type = 'score' AND attempt.total_score >= round_row.pass_mark THEN 'qualified'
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
        SELECT COALESCE(sum(question.marks), 0) AS maximum_score
        FROM public.questions question
        WHERE question.competition_id = round_row.competition_id AND question.round_id = round_row.id
      ) totals
      WHERE registration.competition_id = round_row.competition_id
        AND registration.status = 'approved'
      ON CONFLICT (round_id, user_id) DO NOTHING;
    END LOOP;

    IF NOT competition_row.results_published AND now() >= final_round.result_publish_at THEN
      WITH ranked AS (
        SELECT attempt.id, row_number() OVER (ORDER BY attempt.total_score DESC, attempt.submitted_at ASC NULLS LAST, attempt.id) AS final_rank
        FROM public.exam_attempts attempt
        WHERE attempt.competition_id = competition_row.id
          AND attempt.round_id = final_round.id
          AND attempt.status <> 'in_progress'
      )
      UPDATE public.exam_attempts attempt SET rank = ranked.final_rank
      FROM ranked WHERE attempt.id = ranked.id;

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

      UPDATE public.competitions SET results_published = true, status = 'completed' WHERE id = competition_row.id;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.process_competition_lifecycle() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_competition_lifecycle() TO authenticated, service_role;
