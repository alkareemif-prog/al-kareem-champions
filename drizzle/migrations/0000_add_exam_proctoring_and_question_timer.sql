ALTER TABLE public.competitions
  ADD COLUMN seconds_per_question integer;

ALTER TABLE public.competitions
  ADD CONSTRAINT competitions_seconds_per_question_check
  CHECK (seconds_per_question IS NULL OR seconds_per_question BETWEEN 1 AND 600);

CREATE TABLE public.proctoring_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.exam_attempts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'camera_consent',
    'camera_snapshot',
    'camera_interrupted',
    'tab_hidden',
    'window_blur',
    'fullscreen_exit',
    'question_time',
    'exam_started',
    'exam_submitted'
  )),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  snapshot_path text,
  question_id uuid REFERENCES public.questions(id) ON DELETE SET NULL,
  duration_seconds integer,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);

GRANT SELECT, INSERT ON public.proctoring_logs TO authenticated;
GRANT ALL ON public.proctoring_logs TO service_role;
ALTER TABLE public.proctoring_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Participants and admins read proctoring logs"
  ON public.proctoring_logs FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin(auth.uid()));

CREATE POLICY "Participants record events for their own attempts"
  ON public.proctoring_logs FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.exam_attempts AS a
      WHERE a.id = proctoring_logs.attempt_id
        AND a.user_id = auth.uid()
    )
  );

CREATE POLICY "Participants upload snapshots for their own attempts"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'proctoring-snapshots'
    AND cardinality(storage.foldername(name)) = 3
    AND (storage.foldername(name))[3] = auth.uid()::text
    AND right(name, 4) = '.jpg'
    AND EXISTS (
      SELECT 1 FROM public.exam_attempts AS a
      WHERE a.id::text = (storage.foldername(name))[2]
        AND a.competition_id::text = (storage.foldername(name))[1]
        AND a.user_id = auth.uid()
    )
  );

CREATE POLICY "Participants and admins read proctoring snapshots"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'proctoring-snapshots'
    AND cardinality(storage.foldername(name)) = 3
    AND (
      (storage.foldername(name))[3] = auth.uid()::text
      OR public.is_admin(auth.uid())
    )
  );