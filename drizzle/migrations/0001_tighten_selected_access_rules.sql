DROP POLICY IF EXISTS "Update own or staff" ON public.exam_attempts;
CREATE POLICY "Update own or staff" ON public.exam_attempts
FOR UPDATE TO authenticated
USING (user_id = auth.uid() OR public.is_admin(auth.uid()) OR public.has_role(auth.uid(), 'evaluator'))
WITH CHECK (user_id = auth.uid() OR public.is_admin(auth.uid()) OR public.has_role(auth.uid(), 'evaluator'));

DROP POLICY IF EXISTS "Update own answers or staff" ON public.answers;
CREATE POLICY "Update own answers or staff" ON public.answers
FOR UPDATE TO authenticated
USING (
  public.is_admin(auth.uid())
  OR public.has_role(auth.uid(), 'evaluator')
  OR EXISTS (
    SELECT 1 FROM public.exam_attempts AS a
    WHERE a.id = answers.attempt_id AND a.user_id = auth.uid()
  )
)
WITH CHECK (
  public.is_admin(auth.uid())
  OR public.has_role(auth.uid(), 'evaluator')
  OR EXISTS (
    SELECT 1 FROM public.exam_attempts AS a
    WHERE a.id = answers.attempt_id AND a.user_id = auth.uid()
  )
);

DROP POLICY IF EXISTS "Public verify certificates" ON public.certificates;
CREATE POLICY "Read own certificates or staff" ON public.certificates
FOR SELECT TO authenticated
USING (
  user_id = auth.uid()
  OR public.is_admin(auth.uid())
  OR public.has_role(auth.uid(), 'evaluator')
);
CREATE POLICY "Public published certificate results" ON public.certificates
FOR SELECT TO anon
USING (
  EXISTS (
    SELECT 1 FROM public.competitions AS c
    WHERE c.id = certificates.competition_id AND c.results_published IS TRUE
  )
);
REVOKE SELECT ON TABLE public.certificates FROM anon;
GRANT SELECT (id, participant_name, registration_number, competition_title, score, rank, competition_id, issued_at)
ON TABLE public.certificates TO anon;

DROP POLICY IF EXISTS "Signed-in read certificate assets" ON storage.objects;