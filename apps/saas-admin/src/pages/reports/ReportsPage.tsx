import "./reports.css";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Alert,
  Button,
  Checkbox,
  DatePicker,
  Input,
  RadioGroup,
  SectionHeader,
  Select,
  UiSymbol,
} from "@markiro/ui";
import {
  isPlatformEvidenceReportType,
  platformReportInputSchema,
  type PlatformReport,
  type PlatformReportInput,
} from "@markiro/platform-contracts";

import { ServerProfileNotice } from "../../components/ServerProfileNotice.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { listTenants } from "../tenants/api.js";
import { ReportHistory } from "./ReportHistory.js";
import { createReport, listReportOptions } from "./api.js";
import { ReportProductSelect } from "./ReportProductSelect.js";
import { ReportTimezoneSelect } from "./ReportTimezoneSelect.js";

const defaultTimezone = "Europe/Moscow";
const isoToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: defaultTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
type PlatformReportType = PlatformReportInput["reportType"];
type PlatformReportPrivacy = PlatformReportInput["privacy"];

const TENANT_LIMIT = 10;
function useReportOptions(
  userId: string,
  kind: "lines" | "operators",
  tenantIds: string[],
  search: string,
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey: ["platform", userId, "report-options", tenantIds, kind, search],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => listReportOptions({ tenantIds, kind, search, offset: pageParam }),
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    enabled,
  });
}
export function ReportsPage() {
  const { t, i18n } = useTranslation();
  const calendarProps = {
    locale: i18n.language,
    placeholder: t("reports.calendar.placeholder"),
    clearLabel: t("reports.calendar.clear"),
    calendarLabel: t("reports.calendar.title"),
    previousMonthLabel: t("reports.calendar.previousMonth"),
    nextMonthLabel: t("reports.calendar.nextMonth"),
  };
  const principal = usePlatformPrincipal();
  const queryClient = useQueryClient();
  const canRead = principal.capabilities.includes("reports.read");
  const canCreate = principal.capabilities.includes("reports.create");
  const canIdentify = principal.capabilities.includes("reports.identified");
  const [tenantSearch, setTenantSearch] = useState("");
  const [reportType, setReportType] = useState<PlatformReportType>("shifts");
  const [tenantIds, setTenantIds] = useState<string[]>([]);
  const [initialDate] = useState(isoToday);
  const [fromDate, setFromDate] = useState(initialDate);
  const [toDate, setToDate] = useState(initialDate);
  const [timezone, setTimezone] = useState(defaultTimezone);
  const [periodBasis, setPeriodBasis] = useState<"events" | "production_date">("events");
  const [privacy, setPrivacy] = useState<PlatformReportPrivacy>("pseudonymous");
  const [status, setStatus] = useState<string>("");
  const [outcome, setOutcome] = useState<string>("");
  const [lineId, setLineId] = useState("");
  const [productId, setProductId] = useState("");
  const [operatorId, setOperatorId] = useState("");
  const [gtin14, setGtin14] = useState("");
  const [optionSearch, setOptionSearch] = useState("");
  const [historyOffset, setHistoryOffset] = useState(0);
  const [validationError, setValidationError] = useState<"filters" | "period" | null>(null);

  const tenants = useInfiniteQuery({
    queryKey: ["platform", principal.userId, "report-tenants"],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => listTenants({ page: pageParam, limit: 50 }),
    getNextPageParam: (page) => (page.page * page.limit < page.total ? page.page + 1 : undefined),
    enabled: canRead,
  });
  const directory = new Map(
    (tenants.data?.pages ?? [])
      .flatMap((page) => page.items)
      .map((tenant) => [tenant.id, tenant.name]),
  );
  const matches = [...directory].filter(([, name]) =>
    name.toLowerCase().includes(tenantSearch.toLowerCase().trim()),
  );
  const changeTenant = (id: string, checked: boolean) => {
    if (checked && tenantIds.length >= TENANT_LIMIT) return;
    setLineId("");
    setProductId("");
    setOperatorId("");
    setOptionSearch("");
    setTenantIds((current) =>
      checked ? [...current, id] : current.filter((value) => value !== id),
    );
  };
  const linesEnabled =
    canRead &&
    canCreate &&
    tenantIds.length > 0 &&
    reportType !== "commerceml" &&
    !isPlatformEvidenceReportType(reportType);
  const operatorsEnabled =
    linesEnabled &&
    canIdentify &&
    ["shifts", "shift_operators"].includes(reportType) &&
    privacy !== "aggregate";
  const lines = useReportOptions(principal.userId, "lines", tenantIds, optionSearch, linesEnabled);
  const operators = useReportOptions(
    principal.userId,
    "operators",
    tenantIds,
    optionSearch,
    operatorsEnabled,
  );
  const create = useMutation({
    mutationFn: ({ input, key }: { input: PlatformReportInput; key: string }) =>
      createReport(input, key),
    onError: () => {
      document.getElementById("report-selection-title")?.focus();
    },
    onSuccess: async () => {
      setValidationError(null);
      setHistoryOffset(0);
      await queryClient.invalidateQueries({ queryKey: ["platform", principal.userId, "reports"] });
      document.getElementById("reports-history-title")?.focus();
    },
  });

  if (!canRead) {
    return (
      <section className="platform-page">
        <SectionHeader title={t("reports.title")} />
        <Alert tone="error">{t("reports.forbidden")}</Alert>
      </section>
    );
  }

  const changeType = (next: PlatformReportType) => {
    setReportType(next);
    setStatus("");
    setOutcome("");
    setLineId("");
    setProductId("");
    setOperatorId("");
    setGtin14("");
    setOptionSearch("");
    setValidationError(null);
    if (!(["shifts", "shift_operators"] as PlatformReportType[]).includes(next)) {
      setPeriodBasis("events");
    }
  };
  const deliveryAttempt = create.variables;
  const submit = () => {
    if (!canCreate || !tenantIds.length || create.isPending) return;
    const input: Record<string, unknown> = {
      reportType,
      tenantIds,
      fromDate,
      toDate,
      timezone,
      periodBasis,
      privacy,
    };
    if (status) input.status = status;
    if (outcome) input.outcome = outcome;
    if (lineId) input.lineId = lineId;
    if (productId) input.productId = productId;
    if (operatorId) input.operatorId = operatorId;
    if (gtin14) input.gtin14 = gtin14;
    const parsed = platformReportInputSchema.safeParse(input);
    if (!parsed.success) {
      document.getElementById("report-period")?.focus();
      setValidationError(
        parsed.error.issues.some(
          (issue) => issue.path[0] === "fromDate" || issue.path[0] === "toDate",
        )
          ? "period"
          : "filters",
      );
      return;
    }
    setValidationError(null);
    const attempt = { input: parsed.data, key: crypto.randomUUID() };
    create.mutate(attempt);
  };
  const retry = (report: PlatformReport) => {
    const attempt = { input: report.parameters, key: crypto.randomUUID() };
    create.mutate(attempt);
  };

  return (
    <section className="registry-page reports-page">
      <SectionHeader
        title={t("reports.title")}
        description={t("reports.description")}
        actions={
          canCreate && (
            <a className="commerce-primary" href="#new-report">
              {t("reports.new")}
            </a>
          )
        }
      />
      <ServerProfileNotice kind="productionReports" />
      {create.isSuccess && (
        <Alert tone="ok" role="status">
          {t("reports.accepted")}
        </Alert>
      )}
      <ReportHistory
        offset={historyOffset}
        onChange={setHistoryOffset}
        tenantNames={directory}
        onRepeat={retry}
        creating={create.isPending}
      />
      {canCreate && (
        <section className="report-creation" aria-labelledby="new-report">
          <div className="report-heading">
            <h2 id="new-report" tabIndex={-1}>
              {t("reports.new")}
            </h2>
            <a className="commerce-link" href="#reports-history-title">
              {t("reports.toHistory")} <span aria-hidden="true">↑</span>
            </a>
          </div>
          <form
            className="report-form record-layout"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
            onChange={() => setValidationError(null)}
          >
            <div className="record-main">
              <fieldset>
                <legend>{t("reports.sections.report")}</legend>
                <Select<PlatformReportType>
                  label={t("reports.fields.template")}
                  value={reportType}
                  onValueChange={changeType}
                  options={(
                    [
                      "shifts",
                      "shift_operators",
                      "inventories",
                      "summary",
                      "commerceml",
                      "usage",
                      "quality",
                      "commercial",
                    ] as const
                  ).map((value) => ({ value, label: t(`reports.types.${value}`) }))}
                />

                <div
                  className="report-tenants"
                  role="group"
                  aria-label={t("reports.fields.tenants")}
                >
                  <div className="report-heading">
                    <strong>{t("reports.fields.tenants")}</strong>
                    <span aria-live="polite">
                      {t("reports.selectedCount", { count: tenantIds.length })}
                    </span>
                  </div>
                  {(directory.size > 5 || tenantSearch) && (
                    <Input
                      label={t("reports.tenantSearch")}
                      value={tenantSearch}
                      onChange={(event) => setTenantSearch(event.target.value)}
                    />
                  )}
                  {matches.length > 0 && (
                    <div className="report-tenants__list">
                      {matches.map(([id, name]) => {
                        const checked = tenantIds.includes(id);
                        return (
                          <Checkbox
                            key={id}
                            label={name}
                            checked={checked}
                            disabled={!checked && tenantIds.length >= TENANT_LIMIT}
                            onCheckedChange={(value) => changeTenant(id, value)}
                          />
                        );
                      })}
                    </div>
                  )}
                  {tenants.isSuccess && matches.length === 0 && (
                    <div role="status" className="report-help">
                      {t(tenantSearch ? "reports.noTenantMatches" : "reports.noTenants")}
                    </div>
                  )}
                  {tenants.hasNextPage && !tenants.isFetchNextPageError && (
                    <Button
                      variant="secondary"
                      disabled={tenants.isFetchingNextPage}
                      onClick={() => void tenants.fetchNextPage()}
                    >
                      {t("reports.moreTenants")}
                    </Button>
                  )}
                  {tenants.isPending && <span role="status">{t("reports.loadingTenants")}</span>}
                  {tenants.error && (
                    <Alert tone="error">
                      {t("reports.tenantError")}{" "}
                      <Button
                        variant="secondary"
                        onClick={() =>
                          void (tenants.isFetchNextPageError
                            ? tenants.fetchNextPage()
                            : tenants.refetch())
                        }
                      >
                        {t("panelState.retry")}
                      </Button>
                    </Alert>
                  )}
                </div>
              </fieldset>
              <fieldset className="report-form__grid">
                <legend id="report-period" tabIndex={-1}>
                  {t("reports.sections.period")}
                </legend>
                <DatePicker
                  {...calendarProps}
                  label={t("reports.fields.from")}
                  name="fromDate"
                  value={fromDate}
                  onValueChange={(value) => {
                    setFromDate(value ?? "");
                    setValidationError(null);
                  }}
                />
                <DatePicker
                  {...calendarProps}
                  label={t("reports.fields.to")}
                  name="toDate"
                  value={toDate}
                  onValueChange={(value) => {
                    setToDate(value ?? "");
                    setValidationError(null);
                  }}
                />
                <ReportTimezoneSelect value={timezone} onValueChange={setTimezone} />
                {isPlatformEvidenceReportType(reportType) ? null : (
                  <Select<"events" | "production_date">
                    label={t("reports.fields.basis")}
                    value={periodBasis}
                    onValueChange={setPeriodBasis}
                    options={[
                      { value: "events", label: t("reports.basis.events") },
                      ...(["shifts", "shift_operators"].includes(reportType)
                        ? [
                            {
                              value: "production_date" as const,
                              label: t("reports.basis.production_date"),
                            },
                          ]
                        : []),
                    ]}
                  />
                )}
                <p className="report-help report-wide">{t("reports.dateHelp")}</p>
                {validationError === "period" && (
                  <Alert tone="error">{t("reports.periodError")}</Alert>
                )}
              </fieldset>
              <fieldset className="report-form__grid">
                <legend>{t("reports.sections.filters")}</legend>
                {isPlatformEvidenceReportType(reportType) ? (
                  <p className="report-help">{t("reports.noFilters")}</p>
                ) : reportType === "commerceml" ? (
                  <Select
                    label={t("reports.fields.outcome")}
                    value={outcome}
                    onValueChange={setOutcome}
                    options={[
                      { value: "", label: t("reports.any") },
                      ...["ok", "warn", "error"].map((value) => ({
                        value,
                        label: t(`reports.outcomes.${value}`),
                      })),
                    ]}
                  />
                ) : (
                  <>
                    <Input
                      label={t("reports.fields.optionSearch")}
                      disabled={!linesEnabled}
                      maxLength={200}
                      value={optionSearch}
                      onChange={(event) => {
                        setOptionSearch(event.target.value);
                        setLineId("");
                        setOperatorId("");
                      }}
                    />
                    <div className="report-option-field">
                      <Select
                        label={t("reports.fields.line")}
                        disabled={!linesEnabled}
                        value={lineId}
                        onValueChange={setLineId}
                        options={[
                          { value: "", label: t("reports.any") },
                          ...(lines.data?.pages.flatMap((page) => page.items) ?? []).map(
                            (option) => ({
                              value: option.id,
                              label: option.name,
                            }),
                          ),
                        ]}
                      />
                      {lines.hasNextPage ? (
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={lines.isFetchingNextPage}
                          onClick={() => void lines.fetchNextPage()}
                        >
                          {t("reports.moreOptions")}
                        </Button>
                      ) : null}
                    </div>
                    <ReportProductSelect
                      key={`${reportType}:${tenantIds.join(",")}`}
                      tenantIds={tenantIds}
                      value={productId}
                      onValueChange={setProductId}
                    />
                    <Input
                      label={t("reports.fields.gtin14")}
                      mono
                      inputMode="numeric"
                      pattern="[0-9]{14}"
                      value={gtin14}
                      onChange={(event) => setGtin14(event.target.value)}
                    />
                    {reportType !== "summary" ? (
                      <Select
                        label={t("reports.fields.status")}
                        value={status}
                        onValueChange={setStatus}
                        options={[
                          { value: "", label: t("reports.any") },
                          ...(reportType === "inventories"
                            ? [
                                "draft",
                                "preparing",
                                "ready",
                                "cancelled",
                                "running",
                                "closed",
                                "completed",
                              ]
                            : ["planned", "active", "closed"]
                          ).map((value) => ({
                            value,
                            label: t(`reports.filterStatuses.${value}`),
                          })),
                        ]}
                      />
                    ) : null}
                    {canIdentify &&
                    ["shifts", "shift_operators"].includes(reportType) &&
                    privacy !== "aggregate" ? (
                      <div className="report-option-field">
                        <Select
                          label={t("reports.fields.operator")}
                          disabled={!operatorsEnabled}
                          value={operatorId}
                          onValueChange={setOperatorId}
                          options={[
                            { value: "", label: t("reports.any") },
                            ...(operators.data?.pages.flatMap((page) => page.items) ?? []).map(
                              (option) => ({
                                value: option.id,
                                label: option.name,
                              }),
                            ),
                          ]}
                        />
                        {operators.hasNextPage ? (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={operators.isFetchingNextPage}
                            onClick={() => void operators.fetchNextPage()}
                          >
                            {t("reports.moreOptions")}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                )}
                {(linesEnabled && lines.error) || (operatorsEnabled && operators.error) ? (
                  <Alert tone="error">{t("reports.optionError")}</Alert>
                ) : null}
              </fieldset>
            </div>
            <div className="record-side">
              <div className="record-task">
                <fieldset>
                  <legend>{t("reports.sections.privacy")}</legend>
                  <RadioGroup
                    aria-label={t("reports.sections.privacy")}
                    name="privacy"
                    value={privacy}
                    options={[
                      "pseudonymous",
                      "aggregate",
                      ...(canIdentify ? ["identified"] : []),
                    ].map((value) => ({ value, label: t(`reports.privacy.${value}`) }))}
                    onValueChange={(mode) => {
                      setPrivacy(mode as PlatformReportPrivacy);
                      if (mode === "aggregate") setOperatorId("");
                    }}
                  />
                  <p className="report-help">
                    {t(
                      isPlatformEvidenceReportType(reportType)
                        ? `reports.privacyHelpTenant.${privacy}`
                        : `reports.privacyHelp.${privacy}`,
                    )}
                  </p>
                </fieldset>

                <div role="group" className="report-selection" aria-label={t("reports.selected")}>
                  <h3 id="report-selection-title" tabIndex={-1}>
                    {t("reports.selected")}
                  </h3>
                  {tenantIds.length === 0 && <p className="report-help">{t("reports.choose")}</p>}
                  {tenantIds.map((id) => {
                    const name = directory.get(id) ?? id;
                    return (
                      <div key={id}>
                        <span>{name}</span>
                        <Button
                          variant="ghost"
                          size="compact"
                          aria-label={t("reports.removeTenant", { name })}
                          onClick={() => changeTenant(id, false)}
                        >
                          <UiSymbol name="close" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
                {validationError === "filters" ? (
                  <Alert tone="error">{t("reports.validationError")}</Alert>
                ) : null}
                {create.isError ? (
                  <Alert tone="error">
                    <span>{t("reports.createError")}</span>
                    {deliveryAttempt ? (
                      <Button
                        size="compact"
                        type="button"
                        variant="secondary"
                        disabled={create.isPending}
                        onClick={() => create.mutate(deliveryAttempt)}
                      >
                        {t("reports.retryDelivery")}
                      </Button>
                    ) : null}
                  </Alert>
                ) : null}
                <Button
                  type="submit"
                  disabled={!canCreate || tenantIds.length === 0 || create.isPending}
                  loading={create.isPending}
                >
                  {t("reports.create")}
                </Button>
              </div>
              <details className="report-help">
                <summary>{t("reports.help.title")}</summary>
                <p>{t("reports.help.metrics")}</p>
                <p>{t("reports.help.metadata")}</p>
                <p>{t("reports.help.commerceml")}</p>
                <p>{t("reports.help.evidence")}</p>
              </details>
            </div>
          </form>
        </section>
      )}
    </section>
  );
}
