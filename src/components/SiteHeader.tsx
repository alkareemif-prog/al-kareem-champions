import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Menu, X, LayoutDashboard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FOUNDATION_NAME, LOGO_URL } from "@/lib/brand";
import { useAuth } from "@/hooks/useAuth";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

const NAV = [
  { to: "/", label: "navigation.home" },
  { to: "/events", label: "navigation.events" },
  { to: "/results", label: "navigation.results" },
  { to: "/leaderboard", label: "navigation.leaderboard" },
  { to: "/rules", label: "navigation.rules" },
] as const;

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const { t } = useTranslation();

  return (
    <header className="sticky top-0 z-50 border-b border-border/70 bg-background/90 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4 sm:py-3">
        <Link to="/" className="flex shrink-0 items-center gap-2">
          <img
            src={LOGO_URL}
            alt={t("common.foundationLogo", { name: FOUNDATION_NAME })}
            className="h-9 w-9 object-contain sm:h-11 sm:w-11"
          />
          <span className="font-display max-w-[8.5rem] text-[0.8rem] leading-tight font-semibold tracking-tight text-primary sm:max-w-none sm:text-base">
            {FOUNDATION_NAME}
          </span>
        </Link>

        <nav className="mx-auto hidden items-center gap-1 lg:flex">
          {NAV.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: item.to === "/" }}
              className="rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-primary"
              activeProps={{ className: "text-primary bg-secondary" }}
            >
              {t(item.label)}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2 lg:ml-0">
          {user ? (
            <Button asChild variant="gold" size="sm">
              <Link to="/dashboard">
                <LayoutDashboard /> {t("navigation.dashboard")}
              </Link>
            </Button>
          ) : (
            <Button asChild variant="gold" size="sm">
              <Link to="/auth">{t("navigation.registerLogin")}</Link>
            </Button>
          )}
          <LanguageSwitcher />
          <button
            aria-label={t("navigation.toggleMenu")}
            className="rounded-md p-2 text-primary lg:hidden"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X /> : <Menu />}
          </button>
        </div>
      </div>

      {open && (
        <nav className="animate-in slide-in-from-top-2 fade-in overflow-hidden border-t border-border bg-card px-3 py-2 duration-300 ease-out lg:hidden">
          {NAV.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              onClick={() => setOpen(false)}
              className="block rounded-md px-3 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-secondary hover:text-primary"
            >
              {t(item.label)}
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
}