import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Camera, Clock3, Eye, Loader2, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { getTrustAssessment } from "@/lib/exam-proctoring";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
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
        const { data: questions, error: questionError } = await supabase
          .from("questions")
          .select("id, prompt")
          .in("id", questionIds);
        if (questionError) throw new Error(questionError.message);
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
  const violations = events
    .filter((event) => VIOLATION_TYPES.has(event.event_type))
    .sort((first, second) => Date.parse(first.occurred_at) - Date.parse(second.occurred_at));
  const trust = getTrustAssessment(violations.length);
  const questionTimes = new Map<string, number>();
  for (const event of events) {
    if (event.event_type !== "question_time" || !event.question_id) continue;
    questionTimes.set(
      event.question_id,
      (questionTimes.get(event.question_id) ?? 0) + (event.duration_seconds ?? 0),
    );
  }
  const questionTimeRows = [...questionTimes.entries()]
    .map(([questionId, seconds]) => ({ questionId, seconds }))
    .sort((first, second) => second.seconds - first.seconds);
  const longestQuestionTime = Math.max(0, ...questionTimeRows.map((row) => row.seconds));
  const locale = i18n.resolvedLanguage === "bn" ? "bn-BD" : "en-US";
  const formatNumber = (value: number) => new Intl.NumberFormat(locale).format(value);
  const formatDuration = (seconds: number) =>
    t("admin.integrity.duration", {
      minutes: formatNumber(Math.floor(seconds / 60)),
      seconds: formatNumber(seconds % 60),
    });

  const formatDate = (value: string) =>
    new Intl.DateTimeFormat(locale, {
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
          <div className="space-y-6">
            <section className="grid gap-5 border-b pb-5 sm:grid-cols-3">
              <div className="space-y-2 sm:border-r sm:pr-4">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <ShieldCheck className="size-4 text-primary" />
                  <span>{t("admin.integrity.scoreTitle")}</span>
                </div>
                <div className="flex items-baseline gap-1">
                  <span className="text-3xl font-semibold tabular-nums">{formatNumber(trust.score)}</span>
                  <span className="text-sm text-muted-foreground">/ 100</span>
                </div>
                <Progress value={trust.score} aria-label={t("admin.integrity.trustScore", { score: trust.score })} />
                <Badge variant={trust.band === "clean" ? "default" : "secondary"}>
                  {t(`admin.integrity.band.${trust.band}`)}
                </Badge>
              </div>
              <div className="space-y-2 sm:border-r sm:pr-4">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <AlertTriangle className="size-4" />
                  <span>{t("admin.integrity.violationCount")}</span>
                </div>
                <p className="text-3xl font-semibold tabular-nums">{formatNumber(violations.length)}</p>
                <p className="text-xs text-muted-foreground">{t("admin.integrity.disclaimer")}</p>
              </div>
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Camera className="size-4" />
                  <span>{t("admin.integrity.snapshotCount")}</span>
                </div>
                <p className="text-3xl font-semibold tabular-nums">
                  {formatNumber(reportQuery.data?.snapshots.length ?? 0)}
                </p>
                <p className="text-xs text-muted-foreground">{t("admin.integrity.snapshots")}</p>
              </div>
            </section>

            <section>
              <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold">
                <AlertTriangle className="size-4 text-primary" />
                {t("admin.integrity.violations", { count: violations.length })}
              </h3>
              {violations.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("admin.integrity.noViolations")}</p>
              ) : (
                <ol className="ml-2 space-y-0 border-l border-border">
                  {violations.map((event) => (
                    <li key={event.id} className="relative flex flex-wrap justify-between gap-x-4 gap-y-1 px-5 pb-4 text-sm last:pb-0">
                      <span className="absolute -left-1 top-1 size-2 rounded-full bg-destructive" aria-hidden="true" />
                      <span className="font-medium">
                        {t(`admin.integrity.events.${event.event_type}`, { defaultValue: event.event_type })}
                      </span>
                      <time className="text-muted-foreground" dateTime={event.occurred_at}>
                        {formatDate(event.occurred_at)}
                      </time>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section>
              <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold">
                <Clock3 className="size-4 text-primary" />
                {t("admin.integrity.questionTimes")}
              </h3>
              {questionTimeRows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("admin.integrity.noQuestionTimes")}</p>
              ) : (
                <ol className="space-y-4">
                  {questionTimeRows.map(({ questionId, seconds }, index) => (
                    <li key={questionId} className="space-y-2">
                      <div className="flex items-start justify-between gap-3 text-sm">
                        <span className="min-w-0">
                          <span className="mr-2 text-muted-foreground">{formatNumber(index + 1)}.</span>
                          {reportQuery.data?.questionPrompts[questionId] ?? questionId.slice(0, 8)}
                        </span>
                        <span className="shrink-0 font-medium tabular-nums">
                          {formatDuration(seconds)}
                        </span>
                      </div>
                      <Progress
                        value={longestQuestionTime > 0 ? (seconds / longestQuestionTime) * 100 : 0}
                        aria-label={t("admin.integrity.duration", {
                          minutes: Math.floor(seconds / 60),
                          seconds: seconds % 60,
                        })}
                      />
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section>
              <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold">
                <Camera className="size-4 text-primary" />
                {t("admin.integrity.snapshots")}
              </h3>
              {(reportQuery.data?.snapshots.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">{t("admin.integrity.noSnapshots")}</p>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {reportQuery.data?.snapshots.map((snapshot) => (
                    <figure key={snapshot.id} className="min-w-0 overflow-hidden rounded-md border">
                      <img
                        src={snapshot.url}
                        alt={t("admin.integrity.snapshotAlt")}
                        loading="lazy"
                        className="aspect-video w-full bg-muted object-contain"
                      />
                      <figcaption className="border-t px-2 py-2 text-xs text-muted-foreground">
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