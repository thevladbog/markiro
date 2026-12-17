import { registryReturnTo } from "../pages/commerce/registryReturnTo.js";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";

import { Button, OperationalRail, UiSymbol, VisuallyHidden } from "@markiro/ui";
import type { PlatformCapability } from "@markiro/platform-contracts";

import { usePlatformPrincipal } from "../auth/PlatformAuthBoundary.js";
import { useAuthClient } from "../auth/client.js";
import { MarkiroLogo } from "../components/MarkiroLogo.js";
import { getLeadSummary, leadKeys } from "../pages/leads/api.js";
import { IS_PLATFORM_ONLY } from "../server-profile.js";
import { SUPPORT_CHAT_ENABLED } from "../features.js";
import i18n from "../i18n/index.js";
import { NavigationGuardProvider, useNavigationGuard } from "./NavigationGuard.js";

function AppShellContent() {
  const { t } = useTranslation();
  const principal = usePlatformPrincipal();
  const auth = useAuthClient();
  const user = auth.useSession().data?.user;
  const location = useLocation();
  const navigate = useNavigate();
  const guard = useNavigationGuard(false, false);
  const [railOpen, setRailOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const wasRailOpenRef = useRef(false);

  const hasCapability = (capability: PlatformCapability) =>
    principal.capabilities.includes(capability);
  const isActive = (path: string) =>
    location.pathname === path || location.pathname.startsWith(path + "/");
  const item = (id: string, label: string, to: string, badge?: ReactNode) => ({
    id,
    label,
    to,
    active: isActive(to),
    ...(badge === undefined ? {} : { badge }),
  });
  const when = (capability: PlatformCapability, ...items: ReturnType<typeof item>[]) =>
    hasCapability(capability) ? items : [];

  // The badge is a hint, not a page: a failed summary simply shows no count.
  const leadSummary = useQuery({
    queryKey: leadKeys.summary(),
    queryFn: getLeadSummary,
    enabled: hasCapability("leads.read"),
    staleTime: 60_000,
  });
  const newLeads = leadSummary.data?.newCount ?? 0;
  const leadsBadge =
    newLeads > 0 ? (
      <>
        <span aria-hidden="true">{newLeads}</span>
        <VisuallyHidden>, {t("shell.leadsNew", { count: newLeads })}</VisuallyHidden>
      </>
    ) : undefined;

  const groups = [
    {
      id: "operations",
      label: t("shell.groups.operations"),
      items: [
        item("overview", t("shell.overview"), "/"),
        item("tenants", t("shell.tenants"), "/tenants"),
        ...when(
          "billing.read",
          item("billing-requests", t("shell.billingRequests"), "/billing-requests"),
        ),
        ...when("leads.read", item("leads", t("shell.leads"), "/leads", leadsBadge)),
        ...(SUPPORT_CHAT_ENABLED || IS_PLATFORM_ONLY
          ? when("billing.read", item("support", t("shell.supportEpisodes"), "/support"))
          : []),
      ],
    },
    {
      id: "commerce",
      label: t("shell.groups.commerce"),
      items: [
        ...when("agreements.read", item("agreements", t("shell.agreements"), "/agreements")),
        ...when(
          "billing.read",
          item("offers", t("shell.offers"), "/offers"),
          item("invoices", t("shell.invoices"), "/invoices"),
          item("acts", t("shell.acts"), "/billing-acts"),
          item("payments", t("shell.payments"), "/payments"),
        ),
        ...when("catalog.read", item("catalog", t("shell.catalog"), "/catalog")),
        ...when(
          "services.read",
          item("service-periods", t("shell.servicePeriods"), "/service-periods"),
        ),
      ],
    },
    {
      id: "platform",
      label: t("shell.groups.platform"),
      items: [
        ...when("diagnostics.read", item("monitoring", t("shell.monitoring"), "/monitoring")),
        ...(!IS_PLATFORM_ONLY
          ? when(
              "catalog.read",
              item("national-catalog", t("shell.nationalCatalog"), "/national-catalog"),
            )
          : []),
        ...when(
          "standaloneReleases.manage",
          item("standalone-releases", t("shell.standaloneReleases"), "/standalone-releases"),
        ),
        ...when("reports.read", item("reports", t("shell.reports"), "/reports")),
        ...when("audit.read", item("audit", t("shell.audit"), "/audit")),
        ...when("platformTeam.write", item("team", t("shell.team"), "/team")),
        ...when(
          "billing.read",
          item("organization", t("shell.organization"), "/settings/organization"),
        ),
      ],
    },
  ].filter((group) => group.items.length > 0);

  const section = groups.flatMap((group) => group.items).find((entry) => entry.active);
  const registry =
    section?.to === "/offers" ||
    section?.to === "/billing-acts" ||
    section?.to === "/tenants" ||
    section?.to === "/billing-requests" ||
    section?.to === "/leads"
      ? registryReturnTo(section.to, location.state)
      : section?.to;
  const isDetail = section && section.to !== location.pathname;

  useEffect(() => {
    if (!railOpen) return;
    const rail = railRef.current;
    (
      rail?.querySelector<HTMLElement>('a[aria-current="page"]') ??
      rail?.querySelector<HTMLElement>("a[href]")
    )?.focus();
    const desktop = window.matchMedia?.("(min-width: 1101px)");
    const leaveDrawer = (event: MediaQueryListEvent) => {
      if (event.matches) setRailOpen(false);
    };
    desktop?.addEventListener("change", leaveDrawer);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setRailOpen(false);
        return;
      }
      if (event.key === "Tab") {
        const links = Array.from(rail?.querySelectorAll<HTMLElement>("button, a[href]") ?? []);
        const first = links.at(0);
        const last = links.at(-1);
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      desktop?.removeEventListener("change", leaveDrawer);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [railOpen]);

  useEffect(() => {
    if (wasRailOpenRef.current && !railOpen) {
      menuButtonRef.current?.focus();
    }
    wasRailOpenRef.current = railOpen;
  }, [railOpen]);

  useEffect(() => {
    setRailOpen(false);
  }, [location.key]);

  const signOut = async () => {
    await auth.signOut();
    void navigate("/login", { replace: true });
  };

  return (
    <div className="saas-admin">
      <a className="skip-link" href="#main-content" inert={railOpen}>
        {t("shell.skip")}
      </a>
      <div
        ref={railRef}
        className={railOpen ? "app-rail app-rail--open" : "app-rail"}
        id="platform-navigation"
        {...(railOpen
          ? { role: "dialog", "aria-modal": true, "aria-label": t("shell.navigation") }
          : {})}
      >
        <OperationalRail
          brand={
            <div className="app-rail__brand">
              <MarkiroLogo className="app-rail__logo" variant="on-dark" />
              {railOpen && (
                <button
                  className="app-rail__close"
                  type="button"
                  onClick={() => setRailOpen(false)}
                  aria-label={t("shell.closeNavigation")}
                >
                  <UiSymbol name="close" />
                </button>
              )}
            </div>
          }
          groups={groups}
          navLabel={t("shell.navigation")}
          renderLink={(railItem, content, linkProps) => (
            <NavLink
              to={railItem.to}
              className={linkProps.className}
              aria-current={linkProps["aria-current"]}
              onClick={() => setRailOpen(false)}
            >
              {content}
            </NavLink>
          )}
          footer={
            <div className="app-rail__footer">
              <strong>{user?.name?.trim() || user?.email}</strong>
              <span>{t(`roles.${principal.role}`)}</span>
              <VisuallyHidden>{t("shell.sessionConfirmed")}</VisuallyHidden>
            </div>
          }
        />
      </div>
      {railOpen ? (
        <div className="app-rail__backdrop" aria-hidden="true" onClick={() => setRailOpen(false)} />
      ) : null}
      <div className="app-workspace" inert={railOpen ? true : undefined}>
        <header className="workspace-header">
          <button
            ref={menuButtonRef}
            className="workspace-header__menu"
            type="button"
            aria-label={t("shell.openNavigation")}
            aria-expanded={railOpen}
            aria-controls="platform-navigation"
            onClick={() => setRailOpen((open) => !open)}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="M3 5h18M3 12h18M3 19h18" />
            </svg>
            <span>{t("shell.openNavigation")}</span>
          </button>
          <div className="workspace-header__context">
            {isDetail ? (
              <Link to={registry ?? section.to}>
                {t("shell.workspace")} / {section.label}
              </Link>
            ) : (
              <span>
                {section ? t("shell.workspace") + " / " + section.label : t("shell.workspace")}
              </span>
            )}
          </div>
          <div className="workspace-header__wordmark" aria-hidden="true">
            <MarkiroLogo variant="auto" />
          </div>
          <div className="workspace-header__tools">
            <div className="language-switch" role="group" aria-label={t("shell.language")}>
              <button
                type="button"
                aria-pressed={i18n.language.startsWith("ru")}
                onClick={() => void i18n.changeLanguage("ru")}
              >
                RU
              </button>
              <button
                type="button"
                aria-pressed={i18n.language.startsWith("en")}
                onClick={() => void i18n.changeLanguage("en")}
              >
                EN
              </button>
            </div>
            <Button
              variant="ghost"
              onClick={() => guard.requestProtectedAction(() => void signOut())}
            >
              {t("auth.signOut")}
            </Button>
          </div>
        </header>
        <main className="app-main" id="main-content" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export function AppShell() {
  return (
    <NavigationGuardProvider>
      <AppShellContent />
    </NavigationGuardProvider>
  );
}
