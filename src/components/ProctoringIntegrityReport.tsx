import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Eye, Loader2, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { getTrustAssessment } from "@/lib/exam-proctoring";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const VIOLATION_TYPES = new Set<string>([
  "camera_interrupted",
  "tab_hidden",
  "window_blur",
  "fullscreen_exit",
]);

type IntegrityReportProps = {
  attemptId: string;
  participantName: string;
  registrationNumber: string | null;
};

export function ProctoringIntegrityReport({
  attemptId,
  participantName,
  registrationNumber,
}: IntegrityReportProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const reportQuery = useQuery({
    queryKey: ["proctoring-report", attemptId],
    enabled: open,
    retry: false,
    queryFn: async () => {
      const { data: events, error } = await supabase
        .from("proctoring_logs")
        .select("id, event_type, occurred_at, snapshot_path, question_id, duration_seconds, details")
        .eq("attempt_id", attemptId)
        .order("occurred_at", { ascending: true });
      if (error) throw new Error(error.message);

      const questionIds = [
        ...new Set((events ?? []).flatMap((event) => (event.question_id ? [event.question_id] : []))),
      ];
      const questionPrompts: Record<string, string> = {};
      if (questionIds.length > 0) {
        const { data: questions } = await supabase
          .from("questions")
          .select("id, prompt")
          .in("id", questionIds);
        for (const question of questions ?? []) questionPrompts[question.id] = question.prompt;
      }

      const snapshots = await Promise.all(
        (events ?? [])
          .filter((event) => event.snapshot_path)
          .map(async (event) => {
            const path = event.snapshot_path;
            if (!path) return null;
            const { data } = await supabase.storage
              .from("proctoring-snapshots")
              .createSignedUrl(path, 300);
            return data?.signedUrl
              ? { id: event.id, url: data.signedUrl, occurredAt: event.occurred_at }
              : null;
          }),
      );

      return {
        events: events ?? [],
        questionPrompts,
        snapshots: snapshots.flatMap((snapshot) => (snapshot ? [snapshot] : [])),
      };
    },
  });

  const events = reportQuery.data?.events ?? [];
  const violations = events.filter((event) => VIOLATION_TYPES.has(event.event_type));
  const trust = getTrustAssessment(violations.length);
  const questionTimes = new Map<string, number>();
  for (const event of events) {
    if (event.event_type !== "question_time" || !event.question_id) continue;
    questionTimes.set(
      event.question_id,
      (questionTimes.get(event.question_id) ?? 0) + (event.duration_seconds ?? 0),
    );
  }

  const formatDate = (value: string) =>
    new Intl.DateTimeFormat(i18n.resolvedLanguage === "bn" ? "bn-BD" : "en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Eye /> {t("admin.integrity.viewReport")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("admin.integrity.title")}</DialogTitle>
          <DialogDescription>
            {participantName}
            {registrationNumber ? ` · ${t("dashboard.registrationNumber")}: ${registrationNumber}` : ""}
          </DialogDescription>
        </DialogHeader>

        {reportQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> {t("admin.integrity.loading")}
          </div>
        ) : reportQuery.error ? (
          <p className="py-6 text-sm text-destructive">{t("admin.integrity.error")}</p>
        ) : (
          <div className="space-y-7">
            <section className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="size-5 text-primary" />
                <span className="font-medium">
                  {t(`admin.integrity.band.${trust.band}`)}
                </span>
              </div>
              <Badge variant={trust.band === "clean" ? "default" : "secondary"}>
                {t("admin.integrity.trustScore", { score: trust.score })}
              </Badge>
              <p className="w-full text-xs text-muted-foreground">
                {t("admin.integrity.disclaimer")}
              </p>
            </section>

            <section>
              <h3 className="mb-3 text-sm font-semibold text-primary">
                {t("admin.integrity.violations", { count: violations.length })}
              </h3>
              {violations.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("admin.integrity.noViolations")}</p>
              ) : (
                <ol className="space-y-2">
                  {violations.map((event) => (
                    <li key={event.id} className="flex flex-wrap justify-between gap-2 border-b pb-2 text-sm">
                      <span>{t(`admin.integrity.events.${event.event_type}`, { defaultValue: event.event_type })}</span>
                      <time className="text-muted-foreground">{formatDate(event.occurred_at)}</time>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section>
              <h3 className="mb-3 text-sm font-semibold text-primary">
                {t("admin.integrity.questionTimes")}
              </h3>
              {questionTimes.size === 0 ? (
                <p className="text-sm text-muted-foreground">{t("admin.integrity.noQuestionTimes")}</p>
              ) : (
                <ul className="space-y-2">
                  {[...questionTimes.entries()].map(([questionId, seconds]) => (
                    <li key={questionId} className="flex justify-between gap-3 border-b pb-2 text-sm">
                      <span className="min-w-0 truncate">
                        {reportQuery.data?.questionPrompts[questionId] ?? questionId.slice(0, 8)}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {t("admin.integrity.seconds", { count: seconds })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section>
              <h3 className="mb-3 text-sm font-semibold text-primary">
                {t("admin.integrity.snapshots")}
              </h3>
              {(reportQuery.data?.snapshots.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">{t("admin.integrity.noSnapshots")}</p>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {reportQuery.data?.snapshots.map((snapshot) => (
                    <figure key={snapshot.id} className="overflow-hidden rounded-md border">
                      <img
                        src={snapshot.url}
                        alt={t("admin.integrity.snapshotAlt")}
                        className="aspect-video w-full object-cover"
                      />
                      <figcaption className="p-2 text-xs text-muted-foreground">
                        {formatDate(snapshot.occurredAt)}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}