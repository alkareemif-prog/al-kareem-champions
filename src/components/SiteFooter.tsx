import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Facebook, Youtube, Mail, Phone, ExternalLink } from "lucide-react";
import {
  FOUNDATION_EMAIL,
  FOUNDATION_HELPLINE,
  FOUNDATION_NAME,
  LOGO_URL,
  MAIN_SITE_URL,
} from "@/lib/brand";

export function SiteFooter() {
  const { t } = useTranslation();

  return (
    <footer className="mt-20 bg-gradient-emerald text-primary-foreground">
      <div className="mx-auto grid max-w-7xl gap-10 px-5 py-14 sm:px-6 md:grid-cols-3 md:gap-12">
        <div>
          <div className="flex items-center gap-3">
            <img
              src={LOGO_URL}
              alt={t("common.foundationLogo", { name: FOUNDATION_NAME })}
              className="h-14 w-14 object-contain"
            />
            <span className="font-display text-lg font-semibold">{FOUNDATION_NAME}</span>
          </div>
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-primary-foreground/75">
            {t("footer.tagline")}
          </p>
        </div>

        <div className="space-y-3 text-sm">
          <h3 className="font-display text-gold-light text-xs font-semibold tracking-[0.18em] uppercase">
            {t("footer.contact")}
          </h3>
          <p className="flex items-center gap-2.5 text-primary-foreground/85">
            <Mail className="size-4 shrink-0 opacity-80" /> {FOUNDATION_EMAIL}
          </p>
          <p className="flex items-center gap-2.5 text-primary-foreground/85">
            <Phone className="size-4 shrink-0 opacity-80" /> {FOUNDATION_HELPLINE} ({t("common.helpline")})
          </p>
          <div className="flex gap-4 pt-2">
            <a href={MAIN_SITE_URL} aria-label="Facebook" className="hover:text-gold-light">
              <Facebook className="size-5" />
            </a>
            <a href={MAIN_SITE_URL} aria-label="YouTube" className="hover:text-gold-light">
              <Youtube className="size-5" />
            </a>
          </div>
        </div>

        <div className="space-y-3 text-sm">
          <h3 className="font-display text-gold-light text-xs font-semibold tracking-[0.18em] uppercase">
            {t("footer.quickLinks")}
          </h3>
          <Link to="/rules" className="block text-primary-foreground/85 transition-colors hover:text-gold-light">
            {t("footer.rules")}
          </Link>
          <Link to="/faq" className="block text-primary-foreground/85 transition-colors hover:text-gold-light">
            {t("footer.faq")}
          </Link>
          <Link to="/privacy" className="block text-primary-foreground/85 transition-colors hover:text-gold-light">
            {t("footer.privacy")}
          </Link>
          <Link to="/verify" className="block text-primary-foreground/85 transition-colors hover:text-gold-light">
            {t("footer.certificateVerification")}
          </Link>
          <a
            href={MAIN_SITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-gold-light inline-flex items-center gap-1 pt-2 font-medium"
          >
            {t("footer.visitMain")} <ExternalLink className="size-4" />
          </a>
        </div>
      </div>
      <div className="border-t border-primary-foreground/15 py-4 text-center text-xs text-primary-foreground/70">
        © {new Date().getFullYear()} {FOUNDATION_NAME}. {t("footer.allRightsReserved")}
      </div>
    </footer>
  );
}