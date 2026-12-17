import { WrappingInput } from "../../components/WrappingInput.js";
import "./audit.css";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { platformAuditOutcomeSchema, platformAuditContracts } from "@markiro/platform-contracts";
import {
  Alert,
  Button,
  DatePicker,
  Input,
  SectionHeader,
  Select,
  StatusChip,
  UiSymbol,
  type TagPhase,
} from "@markiro/ui";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import { OffsetPager } from "../../components/OffsetPager.js";
import { RegistryTable } from "../commerce/Registry.js";
import { TenantFilter, useTenantFilterPage } from "../tenants/TenantFilter.js";
import { AuditEventPanel } from "./AuditEventPanel.js";
import { listAuditEvents, type AuditFilters, type AuditEvent } from "./api.js";

/** Preserve the outcomes recorded by each workflow when displaying immutable audit facts. */
export function auditOutcomePhase(outcome: AuditEvent["outcome"]): TagPhase {
  switch (outcome) {
    case "success":
    case "duplicate":
      return "done";
    case "denied":
    case "rejected":
      return "attention";
    case "failed":
    case "failure":
      return "failed";
  }
}

const PAGE_SIZE = 25;
const filterSchema = platformAuditContracts.list.query.omit({ limit: true, offset: true });
const emptyFilters = { action: "", actorId: "", tenantId: "", outcome: "", from: "", to: "" };

function AuditSearch({
  onApply,
  expanded,
}: {
  onApply: (filters: AuditFilters) => void;
  expanded: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [values, setValues] = useState(emptyFilters);
  const [error, setError] = useState("");
  const change = (key: keyof typeof emptyFilters, value: string) => {
    setValues((current) => ({ ...current, [key]: value }));
    setError("");
  };
  const apply = () => {
    const { action, actorId, tenantId, outcome, from, to } = values;
    if (from && to && from > to) {
      setError("audit.periodError");
      return;
    }
    const result = filterSchema.safeParse({
      action: action.trim() || undefined,
      actorId: actorId.trim() || undefined,
      tenantId: tenantId || undefined,
      outcome: outcome || undefined,
      from: from ? new Date(from + "T00:00:00.000+03:00").toISOString() : undefined,
      to: to ? new Date(to + "T23:59:59.999+03:00").toISOString() : undefined,
    });
    if (!result.success) {
      setError("audit.filterError");
      return;
    }
    onApply(result.data);
  };
  const calendarProps = {
    locale: i18n.language,
    placeholder: t("reports.calendar.placeholder"),
    clearLabel: t("reports.calendar.clear"),
    calendarLabel: t("reports.calendar.title"),
    previousMonthLabel: t("reports.calendar.previousMonth"),
    nextMonthLabel: t("reports.calendar.nextMonth"),
  };
  return (
    <form
      className="audit-filters"
      id="audit-filters"
      data-expanded={expanded}
      aria-label={t("audit.filters")}
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
    >
      <Input
        label={t("audit.operationCode")}
        value={values.action}
        maxLength={120}
        placeholder={t("audit.exact")}
        onChange={(event) => change("action", event.target.value)}
      />
      <TenantFilter
        label={t("audit.tenant")}
        value={values.tenantId}
        onChange={(id) => change("tenantId", id)}
      />
      <Select
        label={t("audit.outcome")}
        value={values.outcome}
        onValueChange={(value) => change("outcome", value)}
        options={[
          { value: "", label: t("audit.all") },
          ...platformAuditOutcomeSchema.options.map((value) => ({
            value,
            label:
              t(`audit.outcomes.${value}`) +
              (["failure", "failed"].includes(value) ? " (" + value + ")" : ""),
          })),
        ]}
      />
      <WrappingInput
        label={t("audit.actorId")}
        maxLength={128}
        value={values.actorId}
        placeholder={t("audit.anyActor")}
        onChange={(event) => change("actorId", event.target.value)}
      />
      <DatePicker
        {...calendarProps}
        label={t("reports.fields.from")}
        value={values.from}
        onValueChange={(value) => change("from", value ?? "")}
      />
      <DatePicker
        {...calendarProps}
        label={t("reports.fields.to")}
        value={values.to}
        onValueChange={(value) => change("to", value ?? "")}
      />
      <div className="audit-filters__actions">
        <span>{t("audit.timezone")}</span>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setValues(emptyFilters);
            setError("");
            onApply({});
          }}
        >
          {t("audit.reset")}
        </Button>
        <Button type="submit">{t("audit.apply")}</Button>
      </div>
      {error && <Alert tone="error">{t(error)}</Alert>}
    </form>
  );
}

export function AuditPage() {
  const principal = usePlatformPrincipal();
  const { t } = useTranslation();
  if (!principal.capabilities.includes("audit.read"))
    return (
      <section className="registry-page">
        <SectionHeader title={t("audit.title")} />
        <Alert tone="error">{t("panelState.errors.authorization.title")}</Alert>
      </section>
    );
  return <AuditRegistry key={principal.userId + ":" + principal.role} />;
}

function AuditRegistry() {
  const { t, i18n } = useTranslation();
  const principal = usePlatformPrincipal();
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState<AuditFilters>({});
  const [selected, setSelected] = useState<string | null>(null);
  const directory = useTenantFilterPage(1);
  const names = new Map(directory.data?.items.map((item) => [item.id, item.name]));
  const audit = useQuery({
    queryKey: ["platform", "audit", principal.userId, principal.role, filters, offset],
    queryFn: () => listAuditEvents({ ...filters, limit: PAGE_SIZE, offset }),
  });
  const rows = audit.data?.items ?? [];
  const current = rows.find((row) => row.id === selected);
  const locale = i18n.language.startsWith("en") ? "en-GB" : "ru-RU";
  const day = new Intl.DateTimeFormat(locale, {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const time = new Intl.DateTimeFormat(locale, {
    timeZone: "Europe/Moscow",
    timeStyle: "medium",
    hour12: false,
  });
  const apply = (next: AuditFilters) => {
    setFilters(next);
    setExpanded(false);
    document.getElementById("audit-ledger-title")?.focus();
    setOffset(0);
    setSelected(null);
  };
  return (
    <section className="registry-page audit-page">
      <SectionHeader
        title={t("audit.title")}
        description={t("audit.description")}
        actions={
          <div className="audit-tools">
            <div className="audit-toggle">
              <Button
                aria-expanded={expanded}
                aria-controls="audit-filters"
                onClick={() => setExpanded((open) => !open)}
              >
                {t(expanded ? "audit.hideFilters" : "audit.showFilters")}
                {!expanded && Object.values(filters).some(Boolean)
                  ? " · " + Object.values(filters).filter(Boolean).length
                  : null}
              </Button>
            </div>
            <Button
              variant="secondary"
              aria-label={t("audit.refresh")}
              title={t("audit.refresh")}
              disabled={audit.isFetching}
              aria-busy={audit.isFetching}
              onClick={() => void audit.refetch()}
            >
              <UiSymbol name="sync" />
              <span className="audit-refresh-label">{t("audit.refresh")}</span>
            </Button>
          </div>
        }
      />
      <AuditSearch onApply={apply} expanded={expanded} />
      <section className="registry-body" aria-labelledby="audit-ledger-title">
        <header className="audit-heading">
          <h2 id="audit-ledger-title" tabIndex={-1}>
            {t("audit.registryTitle")}
          </h2>
          <span className="commerce-kicker">{t("audit.registryEyebrow")}</span>
        </header>
        <PanelState
          loading={audit.isPending}
          empty={false}
          error={audit.error}
          onRetry={() => void audit.refetch()}
          loadingText={t("audit.loading")}
        >
          {rows.length ? (
            <RegistryTable
              rows={rows}
              name={t("audit.registryTitle")}
              scrollLabel={t("audit.title")}
              onRowClick={(event) => setSelected(event.id)}
              columns={[
                {
                  key: "company",
                  title: t("audit.action"),
                  render: (event) => (
                    <button
                      type="button"
                      className="audit-link"
                      onClick={() => setSelected(event.id)}
                    >
                      {event.action
                        .split(/(?<=\.)/)
                        .map((part, index) => [part, <wbr key={index} />])}
                    </button>
                  ),
                },
                {
                  key: "time",
                  title: t("audit.time"),
                  render: (event) => (
                    <time dateTime={event.createdAt}>
                      {day.format(new Date(event.createdAt))}
                      <small>{time.format(new Date(event.createdAt))}</small>
                    </time>
                  ),
                },
                {
                  key: "actor",
                  title: t("audit.actor"),
                  render: (event) => (
                    <>
                      {event.actorRole ? t(`roles.${event.actorRole}`) : "—"}
                      {event.actorPlatformUserId && <small>{event.actorPlatformUserId}</small>}
                    </>
                  ),
                },
                {
                  key: "tenant",
                  title: t("audit.tenant"),
                  render: (event) =>
                    event.tenantId ? (names.get(event.tenantId) ?? event.tenantId) : "—",
                },
                {
                  key: "status",
                  title: t("audit.outcome"),
                  render: (event) => (
                    <StatusChip
                      phase={auditOutcomePhase(event.outcome)}
                      label={t(`audit.outcomes.${event.outcome}`)}
                    />
                  ),
                },
              ]}
            />
          ) : (
            <div role="status" className="registry-empty">
              {t(
                offset
                  ? "offsetPager.empty"
                  : Object.values(filters).some(Boolean)
                    ? "audit.noMatch"
                    : "audit.empty",
              )}
            </div>
          )}
        </PanelState>
        <OffsetPager
          label={t("audit.pagination")}
          offset={offset}
          size={PAGE_SIZE}
          count={rows.length}
          nextOffset={audit.data?.nextOffset ?? null}
          onChange={(next) => {
            setOffset(next);
            document.getElementById("audit-ledger-title")?.focus();
          }}
        />
      </section>
      {current && !audit.error && (
        <AuditEventPanel
          event={current}
          phase={auditOutcomePhase(current.outcome)}
          onClose={() => setSelected(null)}
        />
      )}
    </section>
  );
}
