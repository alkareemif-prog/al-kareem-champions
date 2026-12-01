import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const certificateLookupSchema = z.object({
  code: z.string().trim().min(1).max(64),
});

const certificateIdSchema = z.object({
  certificateId: z.string().uuid(),
});

export const verifyCertificate = createServerFn({ method: "GET" })
  .inputValidator((data: unknown) => certificateLookupSchema.parse(data))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let query = supabaseAdmin
      .from("certificates")
      .select(
        "id, participant_name, registration_number, competition_title, score, rank, verification_code, issued_at, competitions!inner(results_published)",
      )
      .eq("competitions.results_published", true)
      .limit(5);

    if (data.code.toUpperCase().startsWith("AKIF-")) {
      query = query.eq("verification_code", data.code.toUpperCase());
    } else {
      query = query.eq("registration_number", data.code);
    }

    const { data: certificates, error } = await query;
    if (error) throw new Error("Certificate lookup failed");

    return (certificates ?? []).map((certificate) => ({
      id: certificate.id,
      participant_name: certificate.participant_name,
      registration_number: certificate.registration_number,
      competition_title: certificate.competition_title,
      score: certificate.score,
      rank: certificate.rank,
      verification_code: certificate.verification_code,
      issued_at: certificate.issued_at,
    }));
  });

export const getPublicCertificateWinners = createServerFn({ method: "GET" }).handler(
  async () => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("certificates")
      .select(
        "id, participant_name, competition_title, score, rank, competitions!inner(results_published)",
      )
      .eq("competitions.results_published", true)
      .lte("rank", 3)
      .order("issued_at", { ascending: false })
      .limit(6);
    if (error) throw new Error("Published results are unavailable");

    return (data ?? []).map((certificate) => ({
      id: certificate.id,
      participant_name: certificate.participant_name,
      competition_title: certificate.competition_title,
      score: certificate.score,
      rank: certificate.rank,
    }));
  },
);

export const getPublicCertificateCount = createServerFn({ method: "GET" }).handler(
  async () => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { count, error } = await supabaseAdmin
      .from("certificates")
      .select("id, competitions!inner(results_published)", { count: "exact", head: true })
      .eq("competitions.results_published", true);
    if (error) throw new Error("Published result totals are unavailable");
    return { certificates: count ?? 0 };
  },
);

export const getPublicLeaderboard = createServerFn({ method: "GET" }).handler(async () => {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .select(
      "id, participant_name, registration_number, competition_title, score, rank, competitions!inner(results_published)",
    )
    .eq("competitions.results_published", true)
    .not("rank", "is", null)
    .order("rank", { ascending: true })
    .limit(100);
  if (error) throw new Error("Published leaderboard is unavailable");

  return (data ?? []).map((certificate) => ({
    id: certificate.id,
    participant_name: certificate.participant_name,
    registration_number: certificate.registration_number,
    competition_title: certificate.competition_title,
    score: certificate.score,
    rank: certificate.rank,
  }));
});

export const getCertificateDownloadData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => certificateIdSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { data: certificate, error: certificateError } = await context.supabase
      .from("certificates")
      .select("id, competition_id")
      .eq("id", data.certificateId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (certificateError || !certificate) throw new Error("Certificate not found");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: template, error: templateError } = await supabaseAdmin
      .from("certificate_templates")
      .select("background_url, fields")
      .eq("competition_id", certificate.competition_id)
      .maybeSingle();
    if (templateError) throw new Error("Certificate template unavailable");

    let backgroundUrl: string | null = null;
    if (template?.background_url) {
      const { data: signedFile, error: storageError } = await supabaseAdmin.storage
        .from("certificate-assets")
        .createSignedUrl(template.background_url, 120);
      if (storageError) throw new Error("Certificate background unavailable");
      backgroundUrl = signedFile.signedUrl;
    }

    return { backgroundUrl, fields: template?.fields ?? [] };
  });