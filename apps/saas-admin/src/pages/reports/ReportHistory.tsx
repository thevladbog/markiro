import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { RecordIdentifier } from "../../components/RecordIdentifier.js";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  DefinitionGrid,
  SidePanel,
  StatusChip,
  UiSymbol,
  type TagPhase,
} from "@markiro/ui";
import type { PlatformReport } from "@markiro/platform-contracts";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { OffsetPager } from "../../components/OffsetPager.js";
import { PanelState } from "../../components/PanelState.js";
import { RegistryTable } from "../commerce/Registry.js";
import { useCommerceFormat } from "../commerce/format.js";
import { downloadReport, listReports, REPORT_PAGE_SIZE } from "./api.js";

function reportStatusPhase(status: PlatformReport["status"]): TagPhase {
  switch (status) {
    case "queued":
      return "planned";
    case "processing":
      return "running";
    case "ready":
      return "done";
    case "failed":
      return "failed";
    case "expired":
      return "retired";
  }
}

function ReportPanel({ report, onClose }: { report: PlatformReport; onClose: () => void }) {
  const { t } = useTranslation();
  const { date, time } = useCommerceFormat();
  const p = report.parameters;
  const stamp = (instant: string | null) =>
    instant ? (
      <time dateTime={instant}>
        {date(instant)} {time(instant)}
      </time>
    ) : (
      "—"
    );
  return (
    <SidePanel open title={t("reports.details")} closeLabel={t("reports.close")} onClose={onClose}>
      <div className="report-panel">
        <div className="report-heading">
          <h3>{t(`reports.types.${p.reportType}`)}</h3>
          <StatusChip
            phase={reportStatusPhase(report.status)}
            label={t(`reports.statuses.${report.status}`)}
          />
        </div>
        {report.errorCode && <Alert tone="error">{t(`reports.errors.${report.errorCode}`)}</Alert>}
        <DefinitionGrid
          layout="rows"
          items={[
            {
              id: "id",
              term: t("reports.identifier"),
              description: <RecordIdentifier value={report.id} label={t("reports.copyId")} />,
            },
            {
              id: "period",
              term: t("reports.dates"),
              description: date(p.fromDate) + " — " + date(p.toDate),
            },
            { id: "timezone", term: t("reports.fields.timezone"), description: p.timezone },
            {
              id: "basis",
              term: t("reports.fields.basis"),
              description: t(`reports.basis.${p.periodBasis}`),
            },
            {
              id: "privacy",
              term: t("reports.sections.privacy"),
              description: t(`reports.privacy.${p.privacy}`),
            },
            {
              id: "scope",
              term: t("reports.ids"),
              description: p.tenantIds.map((id) => <div key={id}>{id}</div>),
              mono: true,
            },
            ...(["lineId", "productId", "operatorId"] as const).flatMap((key) =>
              p[key]
                ? [{ id: key, term: t(`reports.${key}`), description: p[key], mono: true }]
                : [],
            ),
            ...(p.gtin14
              ? [
                  {
                    id: "gtin14",
                    term: t("reports.fields.gtin14"),
                    description: p.gtin14,
                    mono: true,
                  },
                ]
              : []),
            ...(p.status
              ? [
                  {
                    id: "status",
                    term: t("reports.fields.status"),
                    description: t(`reports.filterStatuses.${p.status}`),
                  },
                ]
              : []),
            ...(p.outcome
              ? [
                  {
                    id: "outcome",
                    term: t("reports.fields.outcome"),
                    description: t(`reports.outcomes.${p.outcome}`),
                  },
                ]
              : []),
          ]}
        />
        <h3>{t("reports.exportDetails")}</h3>
        <DefinitionGrid
          layout="rows"
          items={[
            { id: "file", term: t("reports.file"), description: report.filename ?? "—" },
            { id: "rows", term: t("reports.fields.rows"), description: report.rowCount ?? "—" },
            { id: "size", term: t("reports.size"), description: report.byteSize ?? "—" },
            { id: "created", term: t("reports.created"), description: stamp(report.createdAt) },
            { id: "snapshot", term: t("reports.snapshot"), description: stamp(report.snapshotAt) },
            {
              id: "completed",
              term: t("reports.completed"),
              description: stamp(report.completedAt),
            },
            { id: "expires", term: t("reports.deadline"), description: stamp(report.expiresAt) },
          ]}
        />
        <small>{t("reports.timezoneNotice")}</small>
      </div>
    </SidePanel>
  );
}

export function ReportHistory({
  offset,
  onChange,
  tenantNames,
  onRepeat,
  creating,
}: {
  offset: number;
  onChange: (offset: number) => void;
  tenantNames: ReadonlyMap<string, string>;
  onRepeat: (report: PlatformReport) => void;
  creating: boolean;
}) {
  const { t } = useTranslation();
  const principal = usePlatformPrincipal();
  const canCreate = principal.capabilities.includes("reports.create");
  const canDownload = principal.capabilities.includes("reports.download");
  const canIdentify = principal.capabilities.includes("reports.identified");
  const queryClient = useQueryClient();
  const { date, time } = useCommerceFormat();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deadlineNow, setDeadlineNow] = useState(() => Date.now());
  const history = useQuery({
    queryKey: ["platform", principal.userId, "reports", offset],
    queryFn: () => listReports(offset),
    refetchInterval: (query) =>
      query.state.data?.items.some((report) => ["queued", "processing"].includes(report.status))
        ? 3_000
        : false,
  });

  const download = useMutation({
    mutationFn: downloadReport,
    onSuccess: ({ url }) => window.location.assign(url),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["platform", principal.userId, "reports"] }),
  });
  useEffect(() => {
    const nextExpiry = history.data?.items
      .filter((report) => report.status === "ready")
      .map((report) => new Date(report.expiresAt).getTime())
      .filter((expiresAt) => expiresAt > Date.now())
      .sort((left, right) => left - right)[0];
    if (nextExpiry === undefined) return;
    const timer = window.setTimeout(
      () => setDeadlineNow(Date.now()),
      Math.min(2_147_483_647, nextExpiry - Date.now() + 10),
    );
    return () => window.clearTimeout(timer);
  }, [deadlineNow, history.data?.items]);

  const rows = history.data?.items ?? [];
  const selected = rows.find((item) => item.id === selectedId);
  const expired = (report: PlatformReport) =>
    report.status === "ready" &&
    new Date(report.expiresAt).getTime() <= Math.max(deadlineNow, Date.now());
  const action = (report: PlatformReport) => {
    if (report.parameters.privacy === "identified" && !canIdentify) return null;
    if (report.status === "ready" && !expired(report) && canDownload) {
      return (
        <Button
          variant="secondary"
          disabled={download.isPending}
          loading={download.isPending && download.variables === report.id}
          aria-describedby={"report-" + report.id}
          onClick={() => {
            if (new Date(report.expiresAt).getTime() <= Date.now()) {
              setDeadlineNow(Date.now());
              return;
            }
            download.mutate(report.id);
          }}
        >
          {t("reports.download")}
        </Button>
      );
    }
    if (
      (report.status === "expired" || report.status === "failed" || expired(report)) &&
      canCreate
    ) {
      return (
        <Button
          variant="secondary"
          disabled={creating}
          aria-describedby={"report-" + report.id}
          onClick={() => onRepeat(report)}
        >
          {t("reports.retry")}
        </Button>
      );
    }
    return null;
  };
  return (
    <section className="registry-body report-history" aria-labelledby="reports-history-title">
      <header className="report-heading">
        <h2 id="reports-history-title" tabIndex={-1}>
          {t("reports.history")}
        </h2>
        <div>
          <span>{t("reports.timezoneNotice")}</span>
          <Button
            variant="ghost"
            title={t("reports.refresh")}
            aria-label={t("reports.refresh")}
            disabled={history.isFetching}
            aria-busy={history.isFetching}
            onClick={() => void history.refetch()}
          >
            <UiSymbol name="sync" />
          </Button>
        </div>
      </header>
      {download.isError && <Alert tone="error">{t("reports.downloadError")}</Alert>}
      <PanelState
        loading={history.isPending}
        error={history.error}
        onRetry={() => void history.refetch()}
        loadingText={t("reports.loading")}
        empty={false}
      >
        {rows.length ? (
          <RegistryTable
            name={t("reports.history")}
            scrollLabel={t("reports.title")}
            rows={rows}
            onRowClick={(report) => setSelectedId(report.id)}
            columns={[
              {
                key: "company",
                title: t("reports.fields.template"),
                render: (report) => (
                  <>
                    <button
                      type="button"
                      className="report-link"
                      id={"report-" + report.id}
                      onClick={() => setSelectedId(report.id)}
                    >
                      {t(`reports.types.${report.parameters.reportType}`)}
                    </button>
                    <small>{t(`reports.privacy.${report.parameters.privacy}`)}</small>
                  </>
                ),
              },
              {
                key: "scope",
                title: t("reports.fields.scope"),
                render: ({ parameters: p }) => (
                  <>
                    {p.tenantIds.map((id) => tenantNames.get(id) ?? id).join(", ")}
                    <small>
                      {date(p.fromDate)}
                      {p.fromDate !== p.toDate && " — " + date(p.toDate)}
                    </small>
                  </>
                ),
              },
              {
                key: "created",
                title: t("reports.fields.created"),
                render: (report) => (
                  <>
                    <time dateTime={report.createdAt}>
                      {date(report.createdAt)} {time(report.createdAt)}
                    </time>
                    <small>
                      {t("reports.expires")}{" "}
                      <time dateTime={report.expiresAt}>
                        {date(report.expiresAt)} {time(report.expiresAt)}
                      </time>
                    </small>
                  </>
                ),
              },
              {
                key: "rows",
                title: t("reports.fields.rows"),
                align: "right",
                render: (report) => report.rowCount ?? "—",
              },
              {
                key: "status",
                title: t("reports.statusLabel"),
                render: (report) => (
                  <>
                    <StatusChip
                      phase={reportStatusPhase(report.status)}
                      label={t(`reports.statuses.${report.status}`)}
                    />
                    {report.errorCode && <small>{t(`reports.errors.${report.errorCode}`)}</small>}
                    {expired(report) && <small>{t("reports.expiredHint")}</small>}
                  </>
                ),
              },
              {
                key: "actions",
                title: t("reports.fields.actions"),
                align: "right",
                render: action,
              },
            ]}
          />
        ) : (
          <div role="status" className="registry-empty">
            {t(offset ? "offsetPager.empty" : "reports.empty")}
          </div>
        )}
      </PanelState>
      <OffsetPager
        label={t("reports.historyPages")}
        offset={offset}
        count={rows.length}
        size={REPORT_PAGE_SIZE}
        nextOffset={history.data?.nextOffset ?? null}
        onChange={(next) => {
          onChange(next);
          document.getElementById("reports-history-title")?.focus();
        }}
      />
      {selected && !history.error && (
        <ReportPanel report={selected} onClose={() => setSelectedId(null)} />
      )}
    </section>
  );
}
