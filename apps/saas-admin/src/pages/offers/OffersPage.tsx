import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import {
  Alert,
  Button,
  DatePicker,
  Input,
  SectionHeader,
  Select,
  Spinner,
  StatusChip,
  type TagPhase,
} from "@markiro/ui";
import {
  platformOfferWorkspaceContracts,
  platformUuidSchema,
  type OfferRegistryQuery,
} from "@markiro/platform-contracts";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { listOfferRegistry } from "./api.js";
import { TenantFilter } from "../tenants/TenantFilter.js";
import { RegistryTable } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { registryReturnTo } from "../commerce/registryReturnTo.js";

const statuses = ["draft", "published", "paid", "superseded", "cancelled", "expired"] as const;

/**
 * Фактический union — `offerStatusSchema`
 * (`packages/platform-contracts/src/commercial.ts`): шесть значений. Раньше
 * три ветки схлопывали `published`, `superseded`, `cancelled` и `expired` в
 * один и тот же `info`, и заменённое или отменённое предложение выглядело
 * как обычное ожидание. `published` — предложение отправлено, ждёт решения
 * тенанта (`running`, симметрично `AGREEMENT_STATUS_TO_PHASE.sent`).
 * `superseded`/`cancelled`/`expired` — три разных способа выйти из оборота,
 * запись цела (`retired`).
 */
export const OFFER_STATUS_TO_PHASE = {
  draft: "draft",
  published: "running",
  paid: "done",
  superseded: "retired",
  cancelled: "retired",
  expired: "retired",
} as const satisfies Record<(typeof statuses)[number], TagPhase>;

function nextMoscowMidnight(day: string): string {
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return `${next.toISOString().slice(0, 10)}T00:00:00+03:00`;
}

function inclusiveMoscowDay(exclusiveEnd: string | undefined): string {
  if (!exclusiveEnd) return "";
  // Read the last included instant in Moscow, including legacy end-of-day URLs.
  return new Date(new Date(exclusiveEnd).getTime() - 1 + 3 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

export function OffersPage() {
  const [search] = useSearchParams();
  const location = useLocation();
  const selected = platformUuidSchema.safeParse(search.get("selected"));
  if (selected.success)
    return (
      <Navigate
        replace
        to={`/offers/${selected.data}`}
        state={{
          ...((location.state ?? {}) as object),
          returnTo: registryReturnTo("/offers", { returnTo: `/offers${location.search}` }),
        }}
      />
    );
  return <OfferRegistryPage />;
}

function OfferRegistryPage() {
  const { t, i18n } = useTranslation();
  const principal = usePlatformPrincipal();
  const { date, money } = useCommerceFormat();
  const location = useLocation();
  const [search, setSearch] = useSearchParams();
  const [text, setText] = useState(search.get("search") ?? "");
  const [datesOpen, setDatesOpen] = useState(false);
  const hasDates = search.has("createdFrom") || search.has("createdTo");
  const parsed = platformOfferWorkspaceContracts.registry.query.safeParse(
    Object.fromEntries(
      [...search].filter(([key]) =>
        ["search", "tenantId", "status", "createdFrom", "createdTo", "page", "limit"].includes(key),
      ),
    ),
  );
  const query: OfferRegistryQuery = parsed.success ? parsed.data : { page: 1, limit: 25 };
  const canRead = principal.capabilities.includes("billing.read");
  const offers = useQuery({
    queryKey: ["platform", "offers", "registry", query],
    queryFn: () => listOfferRegistry(query),
    placeholderData: keepPreviousData,
    enabled: canRead && parsed.success,
  });
  useEffect(() => {
    setText(search.get("search") ?? "");
  }, [search]);
  useEffect(() => {
    if (text.trim() === (search.get("search") ?? "")) return;
    const timer = window.setTimeout(
      () =>
        setSearch(
          (previous) => {
            const next = new URLSearchParams(previous);
            next.delete("page");
            if (text.trim()) next.set("search", text.trim());
            else next.delete("search");
            return next;
          },
          { replace: true },
        ),
      350,
    );
    return () => window.clearTimeout(timer);
  }, [text, search, setSearch]);
  function change(key: string, value: string) {
    setSearch((previous) => {
      const next = new URLSearchParams(previous);
      if (key !== "page") next.delete("page");
      if (text.trim()) next.set("search", text.trim());
      else next.delete("search");
      if (key === "period") {
        next.delete("createdFrom");
        next.delete("createdTo");
      } else if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  }
  const showDates = hasDates || datesOpen;
  const calendar = {
    locale: i18n.language,
    placeholder: t("reports.calendar.placeholder"),
    clearLabel: t("reports.calendar.clear"),
    calendarLabel: t("reports.calendar.title"),
    previousMonthLabel: t("reports.calendar.previousMonth"),
    nextMonthLabel: t("reports.calendar.nextMonth"),
  };
  return (
    <section className="registry-page offers-registry">
      <SectionHeader
        title={t("offers.title")}
        description={t("offers.description")}
        actionsLabel={t("offers.actionsLabel")}
        actions={
          principal.capabilities.includes("billing.write") ? (
            <Link className="commerce-primary" to="/offers/new">
              {t("offers.create")}
            </Link>
          ) : undefined
        }
      />
      {!canRead ? (
        <Alert tone="error">{t("offerWorkspace.errors.forbidden")}</Alert>
      ) : (
        <>
          {!principal.capabilities.includes("billing.write") ? (
            <p className="offer-muted">{t("offerWorkspace.readOnly")}</p>
          ) : null}
          <div className="registry-period-filters">
            <div className="registry-filters" role="group" aria-label={t("offers.registryTitle")}>
              <Input
                label={t("offerWorkspace.search")}
                placeholder={t("offerWorkspace.searchHint")}
                value={text}
                maxLength={200}
                onChange={(event) => setText(event.target.value)}
              />
              <TenantFilter
                label={t("offerWorkspace.tenantFilter")}
                value={query.tenantId ?? ""}
                onChange={(value) => change("tenantId", value)}
              />
              <Select
                label={t("offers.status")}
                value={query.status ?? ""}
                options={[
                  { value: "", label: t("offerWorkspace.allStatuses") },
                  ...statuses.map((value) => ({
                    value,
                    label: t(`offerWorkspace.status.${value}`),
                  })),
                ]}
                onValueChange={(value) => change("status", value)}
              />
              <Button
                variant="secondary"
                aria-expanded={showDates}
                aria-controls="registry-period-fields"
                onClick={() => {
                  if (hasDates) change("period", "");
                  setDatesOpen(!showDates);
                }}
              >
                {t(hasDates ? "offerWorkspace.clearDates" : "offerWorkspace.period")}
              </Button>
            </div>
            <div id="registry-period-fields" hidden={!showDates} className="registry-period-fields">
              <DatePicker
                {...calendar}
                label={t("offerWorkspace.createdFrom")}
                value={query.createdFrom?.slice(0, 10) ?? ""}
                onValueChange={(value) =>
                  change("createdFrom", value ? `${value}T00:00:00+03:00` : "")
                }
              />
              <DatePicker
                {...calendar}
                label={t("offerWorkspace.createdTo")}
                value={inclusiveMoscowDay(query.createdTo)}
                onValueChange={(value) =>
                  change("createdTo", value ? nextMoscowMidnight(value) : "")
                }
              />
              <p className="offer-muted">{t("offerWorkspace.periodTimezone")}</p>
            </div>
            {(search.size > 0 || text) && (
              <Button
                variant="ghost"
                size="compact"
                onClick={() => {
                  setDatesOpen(false);
                  setText("");
                  setSearch({});
                }}
              >
                {t("offerWorkspace.clearFilters")}
              </Button>
            )}
          </div>
          {!parsed.success ? (
            <Alert tone="error">{t("offerWorkspace.invalidFilters")}</Alert>
          ) : offers.isPending ? (
            <Spinner label={t("shell.routeLoading")} />
          ) : offers.error ? (
            <Alert tone="error">
              {t("offers.loadError")}{" "}
              <Button size="compact" variant="secondary" onClick={() => void offers.refetch()}>
                {t("offerWorkspace.retry")}
              </Button>
            </Alert>
          ) : (
            <div className="registry-body" aria-busy={offers.isFetching}>
              {offers.data.items.length === 0 ? (
                <p role="status" className="registry-empty">
                  {t("offerWorkspace.empty")}
                </p>
              ) : (
                <RegistryTable
                  name={t("offers.registryTitle")}
                  rows={offers.data.items}
                  columns={[
                    {
                      key: "number",
                      width: 144,
                      title: t("offerWorkspace.offer"),
                      mono: true,
                      render: (offer) => (
                        <>
                          <Link
                            to={"/offers/" + offer.id}
                            state={{ returnTo: "/offers" + location.search }}
                          >
                            {offer.number ?? t("offerWorkspace.status.draft")}
                          </Link>
                          <small>
                            {t("offerWorkspace.revision", { revision: offer.revision })} ·{" "}
                            {date(offer.createdAt)}
                          </small>
                        </>
                      ),
                    },
                    {
                      key: "company",
                      title: t("offerWorkspace.tenantFilter"),
                      render: (offer) => (
                        <>
                          <Link to={"/tenants/" + offer.tenantId}>{offer.tenantName}</Link>
                          {offer.buyerLegalName !== offer.tenantName && (
                            <small>
                              {offer.buyerLegalName ?? t("offerWorkspace.noRequisites")}
                            </small>
                          )}
                          {offer.buyerTaxId && (
                            <small>
                              {t("offerWorkspace.inn")} {offer.buyerTaxId}
                            </small>
                          )}
                        </>
                      ),
                    },
                    {
                      key: "lines",
                      width: 151,
                      title: t("offerWorkspace.composition"),
                      render: (offer) => (
                        <>
                          {offer.lineSummary.map((line, index) => (
                            <span key={index}>{line}</span>
                          ))}
                          {offer.lineCount > offer.lineSummary.length && (
                            <small>
                              {t("offerWorkspace.moreLines", {
                                count: offer.lineCount - offer.lineSummary.length,
                              })}
                            </small>
                          )}
                          {!offer.lineCount && "—"}
                        </>
                      ),
                    },
                    {
                      key: "expires",
                      width: 111,
                      title: t("offerWorkspace.expiresAt"),
                      mono: true,
                      render: (offer) =>
                        offer.expiresAt ? date(offer.expiresAt) : t("offerWorkspace.noExpiry"),
                    },
                    {
                      key: "total",
                      width: 138,
                      title: t("offers.total"),
                      align: "right",
                      mono: true,
                      render: (offer) => money(offer.total),
                    },
                    {
                      key: "status",
                      width: 145,
                      title: t("offers.status"),
                      render: (offer) => (
                        <StatusChip
                          phase={OFFER_STATUS_TO_PHASE[offer.status]}
                          label={t("offerWorkspace.status." + offer.status)}
                        />
                      ),
                    },
                  ]}
                />
              )}
              <footer className="registry-footer offer-registry-footer">
                <span aria-live="polite">
                  {t("offerWorkspace.count", { count: offers.data.total })}
                </span>
                <Select
                  native
                  label={t("offerWorkspace.pageSize")}
                  style={{ flexDirection: "row" }}
                  value={String(query.limit)}
                  options={["25", "50", "100"]}
                  onValueChange={(value) => change("limit", value)}
                />
                <div>
                  <Button
                    variant="ghost"
                    disabled={query.page <= 1 || offers.isPlaceholderData}
                    onClick={() => change("page", String(query.page - 1))}
                  >
                    {t("offerWorkspace.previous")}
                  </Button>
                  <span>
                    {t("offerWorkspace.pageOf", {
                      page: offers.data.page,
                      pages: Math.max(1, Math.ceil(offers.data.total / offers.data.limit)),
                    })}
                  </span>
                  <Button
                    variant="ghost"
                    disabled={
                      offers.isPlaceholderData || query.page * query.limit >= offers.data.total
                    }
                    onClick={() => change("page", String(query.page + 1))}
                  >
                    {t("offerWorkspace.next")} <span aria-hidden="true">→</span>
                  </Button>
                </div>
              </footer>
            </div>
          )}
        </>
      )}
    </section>
  );
}
