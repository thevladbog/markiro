import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";

import {
  LANDING_LEAD_REQUEST_KINDS,
  LANDING_LEAD_STATUSES,
  platformLeadListQuerySchema,
} from "@markiro/platform-contracts";
import {
  Alert,
  Button,
  DatePicker,
  EmptyState,
  Input,
  SectionHeader,
  Select,
  Spinner,
  StatusChip,
  type TableColumn,
} from "@markiro/ui";

import { RegistryTable, RegistryPager } from "../commerce/Registry.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { leadKeys, listLeads, type LeadListItem } from "./api.js";
import { formatLeadDate, formatLeadDateTime, LEAD_STATUS_TO_PHASE } from "./leadFormat.js";

const PAGE_SIZE = 50;
const FILTER_KEYS = ["search", "status", "kind", "from", "to", "page"] as const;

export function LeadsPage() {
  const { t, i18n } = useTranslation();
  const principal = usePlatformPrincipal();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const state = { returnTo: "/leads" + location.search };
  const [datesOpen, setDatesOpen] = useState(false);
  const hasDates = params.has("from") || params.has("to");
  const showDates = hasDates || datesOpen;
  const [text, setText] = useState(params.get("search") ?? "");
  const parsed = platformLeadListQuerySchema.safeParse({
    ...Object.fromEntries(
      [...params].filter(([key]) => (FILTER_KEYS as readonly string[]).includes(key)),
    ),
    limit: PAGE_SIZE,
  });
  const query = parsed.success ? parsed.data : { page: 1, limit: PAGE_SIZE };
  const canRead = principal.capabilities.includes("leads.read");
  const leads = useQuery({
    queryKey: leadKeys.list(query),
    queryFn: () => listLeads(query),
    placeholderData: keepPreviousData,
    enabled: canRead && parsed.success,
  });

  // Only the search parameter resets the box: another filter changing inside
  // the debounce must not overwrite what is being typed.
  const searchParam = params.get("search") ?? "";
  useEffect(() => {
    setText(searchParam);
  }, [searchParam]);
  useEffect(() => {
    if (text.trim() === (params.get("search") ?? "")) return;
    const timer = window.setTimeout(
      () =>
        setParams(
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
  }, [text, params, setParams]);

  function change(key: (typeof FILTER_KEYS)[number], value: string) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (key !== "page" || text.trim() !== searchParam) next.delete("page");
      if (text.trim()) next.set("search", text.trim());
      else next.delete("search");
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  }

  const language = i18n.resolvedLanguage ?? i18n.language;
  const calendar = {
    locale: i18n.language,
    placeholder: t("reports.calendar.placeholder"),
    clearLabel: t("reports.calendar.clear"),
    calendarLabel: t("reports.calendar.title"),
    previousMonthLabel: t("reports.calendar.previousMonth"),
    nextMonthLabel: t("reports.calendar.nextMonth"),
  };
  const filtered = FILTER_KEYS.some((key) => key !== "page" && params.has(key));

  const columns: TableColumn<LeadListItem>[] = [
    {
      key: "number",
      title: t("leads.columns.company"),
      render: (lead) => (
        <>
          <Link to={`/leads/${lead.id}`} state={state}>
            <span>{lead.company ?? t("leads.noCompany")}</span>
          </Link>
          <small>
            {lead.anonymized ? t("leads.anonymizedShort") : (lead.email ?? "—")}
            {lead.inn ? ` · ${t("leads.innShort", { inn: lead.inn })}` : ""}
          </small>
        </>
      ),
    },
    {
      key: "lastEvent",
      width: "19%",
      title: t("leads.columns.lastEvent"),
      render: (lead) =>
        lead.lastEvent ? (
          <span className="leads-cell">
            <span>{t(`leads.eventKind.${lead.lastEvent.kind}`)}</span>
            <small>{formatLeadDateTime(lead.lastEvent.createdAt, language)}</small>
          </span>
        ) : (
          "—"
        ),
    },
    {
      key: "tariff",
      width: 90,
      title: t("leads.columns.tariff"),
      mono: true,
      render: (lead) => lead.tariffCode ?? "—",
    },
    {
      key: "nextTouch",
      width: 166,
      title: t("leads.columns.nextTouch"),
      mono: true,
      render: (lead) => (lead.nextTouchAt ? formatLeadDate(lead.nextTouchAt, language) : "—"),
    },
    {
      key: "status",
      width: 171,
      title: t("leads.columns.status"),
      render: (lead) => (
        <StatusChip
          phase={LEAD_STATUS_TO_PHASE[lead.status]}
          label={t(`leads.status.${lead.status}`)}
        />
      ),
    },
  ];
  const pageCount = Math.max(1, Math.ceil((leads.data?.total ?? 0) / PAGE_SIZE));

  return (
    <section className="registry-page leads-registry">
      <SectionHeader title={t("leads.title")} description={t("leads.description")} />
      {!canRead ? (
        <Alert tone="error">{t("leads.forbidden")}</Alert>
      ) : (
        <>
          <form
            className="registry-period-filters"
            aria-label={t("leads.filters.label")}
            onSubmit={(event) => event.preventDefault()}
          >
            <div className="registry-filters">
              <Input
                label={t("leads.filters.search")}
                value={text}
                maxLength={200}
                type="search"
                onChange={(event) => setText(event.target.value)}
              />
              <Select
                label={t("leads.filters.status")}
                value={query.status ?? ""}
                options={[
                  { value: "", label: t("leads.filters.allStatuses") },
                  ...LANDING_LEAD_STATUSES.map((value) => ({
                    value,
                    label: t(`leads.status.${value}`),
                  })),
                ]}
                onValueChange={(value) => change("status", value)}
              />
              <Select
                label={t("leads.filters.kind")}
                value={query.kind ?? ""}
                options={[
                  { value: "", label: t("leads.filters.allKinds") },
                  ...LANDING_LEAD_REQUEST_KINDS.map((value) => ({
                    value,
                    label: t(`leads.eventKind.${value}`),
                  })),
                ]}
                onValueChange={(value) => change("kind", value)}
              />
              <Button
                variant="secondary"
                aria-expanded={showDates}
                aria-controls="lead-dates"
                onClick={() => {
                  if (hasDates) {
                    const next = new URLSearchParams(params);
                    next.delete("from");
                    next.delete("to");
                    next.delete("page");
                    setParams(next);
                  }
                  setDatesOpen(!showDates);
                }}
              >
                {t(hasDates ? "offerWorkspace.clearDates" : "offerWorkspace.period")}
              </Button>
            </div>
            <div className="registry-period-fields" hidden={!showDates} id="lead-dates">
              <DatePicker
                {...calendar}
                label={t("leads.filters.from")}
                value={query.from ?? ""}
                onValueChange={(value) => change("from", value ?? "")}
              />
              <DatePicker
                {...calendar}
                label={t("leads.filters.to")}
                value={query.to ?? ""}
                onValueChange={(value) => change("to", value ?? "")}
              />
              <p className="offer-muted">{t("leads.filters.timezone")}</p>
            </div>
            {(filtered || text || params.size > 0) && (
              <Button
                variant="ghost"
                size="compact"
                onClick={() => {
                  setDatesOpen(false);
                  setText("");
                  setParams({});
                }}
              >
                {t("leads.filters.clear")}
              </Button>
            )}
          </form>
          {!parsed.success ? (
            <Alert tone="error">{t("leads.filters.invalid")}</Alert>
          ) : leads.isPending ? (
            <div role="status">
              <Spinner label={t("leads.loading")} />
            </div>
          ) : leads.error ? (
            <Alert tone="error">
              {t("leads.loadError")}{" "}
              <Button size="compact" variant="secondary" onClick={() => void leads.refetch()}>
                {t("leads.retry")}
              </Button>
            </Alert>
          ) : (
            <div className="registry-body" aria-busy={leads.isFetching}>
              {leads.data.items.length ? (
                <RegistryTable
                  name={t("leads.registry")}
                  scrollLabel={t("leads.tableRegion")}
                  rows={leads.data.items}
                  columns={columns}
                  onRowClick={(lead) => void navigate("/leads/" + lead.id, { state })}
                />
              ) : (
                <EmptyState
                  title={t(filtered ? "leads.filteredEmpty.title" : "leads.empty.title")}
                  hint={t(filtered ? "leads.filteredEmpty.hint" : "leads.empty.hint")}
                />
              )}
              <RegistryPager
                section="leads"
                page={query.page}
                pages={pageCount}
                pending={leads.isPlaceholderData}
                summary={t("leads.count", { count: leads.data.total })}
                onChange={(n) => change("page", n === 1 ? "" : String(n))}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
