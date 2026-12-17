import {
  Alert,
  Button,
  DataTabs,
  Input,
  PageHeader,
  Select,
  Table,
  type TableColumn,
} from "@markiro/ui";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";

import type { ChzDocumentRow } from "../../../host/chz-documents.js";
import { OfficeIcon } from "../../OfficeIcon.js";
import { DateRange, ListCard } from "../../list/ListCard.js";
import { ListEmpty, ListError, ListNothing, ListSkeleton } from "../../list/ListStates.js";
import { ChzSyncButton } from "./ChzRemoteDocuments.js";
import { useChzAccess } from "../access.js";
import { useOfficeQuery } from "../../office-query.js";
import {
  codeDeadline,
  documentNumber,
  DOCUMENT_STATES,
  DOCUMENT_TYPES,
  ENVIRONMENTS,
  registryFilters,
} from "./model.js";
import {
  ChzState,
  Contour,
  DOCUMENTS_PATH,
  DOCUMENTS_QUERY,
  NewOrderLink,
  count,
  describeDeadline,
  formatDate,
  formatUpdated,
  registryStateLabel,
} from "./shared.js";

const TABS = ["all", ...DOCUMENT_TYPES] as const;

function rowPath(row: ChzDocumentRow): string | null {
  if (row.direct === true) return `${DOCUMENTS_PATH}/direct/${row.id}`;
  if (row.remoteKind !== undefined) return `${DOCUMENTS_PATH}/remote/${row.id}`;
  if (row.type === "order") return `${DOCUMENTS_PATH}/orders/${encodeURIComponent(row.id)}`;
  if (row.type === "aggregation")
    return `${DOCUMENTS_PATH}/aggregation/${encodeURIComponent(row.id)}`;
  return null;
}

function rowAnchor(id: string): string {
  return `chz-document-${id}`;
}

export function ChzDocumentsPage() {
  const { t } = useTranslation();
  const access = useChzAccess();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const panelId = useId();
  const restored = useRef<string | null>(null);
  const search = params.get("q") ?? "";
  const [settledSearch, settleSearch] = useState(search);
  useEffect(() => {
    const timeout = setTimeout(() => settleSearch(search), 250);
    return () => clearTimeout(timeout);
  }, [search]);

  const filter = registryFilters(params);
  const queryParams = new URLSearchParams(params);
  queryParams.set("q", settledSearch);
  const query = registryFilters(queryParams);
  const reversed = query.from !== undefined && query.to !== undefined && query.from > query.to;
  const documents = useOfficeQuery(
    [...DOCUMENTS_QUERY, query],
    (api, token) => api.listChzDocuments(token, query),
    { enabled: !reversed },
  );
  const previous = DOCUMENTS_PATH + location.search;

  useEffect(() => {
    const state: unknown = location.state;
    const restoreId =
      state !== null && typeof state === "object" && "chzRestoreRow" in state
        ? state.chzRestoreRow
        : null;
    if (typeof restoreId !== "string" || restored.current === location.key || !documents.isSuccess)
      return;
    const target = document.getElementById(rowAnchor(restoreId));
    if (target === null) return;
    restored.current = location.key;
    target.scrollIntoView?.({ block: "nearest" });
    target.focus({ preventScroll: true });
  }, [documents.isSuccess, location.key, location.state]);

  const update = (key: string, value: string) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (key === "q") next.delete("shiftId");
        if (value) next.set(key, value);
        else next.delete(key);
        if (key !== "page") next.delete("page");
        return next;
      },
      { replace: true },
    );
  };
  const reset = () => {
    const next = new URLSearchParams();
    if (filter.type !== undefined) next.set("tab", filter.type);
    settleSearch("");
    setParams(next, { replace: true });
  };

  const filtered = Boolean(
    filter.query || filter.state || filter.environment || filter.from || filter.to,
  );
  const period = [filter.from, filter.to]
    .map((date) => (date === undefined ? "…" : formatDate(date)))
    .join(" — ");
  const tableLabel = t("office.chzDocuments.title");
  const now = new Date();
  const columns: TableColumn<ChzDocumentRow>[] = [
    {
      key: "number",
      title: t("office.chzDocuments.columns.document"),
      render: (row) => {
        const path = rowPath(row);
        const category = t(`office.chzDocuments.type.${row.type}`);
        const label =
          row.remoteKind === undefined
            ? category
            : t(`office.chzDirect.type.${row.remoteKind}`, { defaultValue: category });
        const number =
          row.remoteKind === undefined
            ? documentNumber(row.id, row.type)
            : (row.externalId ?? row.id);
        const title = (
          <>
            <strong>{label}</strong>
            <small className="font-mono">{number}</small>
          </>
        );
        return path === null ? (
          <span className="chz-documents__cell">{title}</span>
        ) : (
          <Link
            id={rowAnchor(row.id)}
            className="chz-documents__cell chz-documents__row-link"
            to={path}
            state={{ chzRegistry: previous, rowId: row.id }}
            aria-label={t("office.chzDocuments.openDocument", {
              label,
              number,
            })}
          >
            {title}
          </Link>
        );
      },
    },
    {
      key: "source",
      title: t("office.chzDocuments.columns.source"),
      wrap: true,
      minWidth: 188,
      render: (row) => (
        <span className="chz-documents__cell">
          <span>
            {row.productName ??
              (row.shiftNumber === null
                ? (row.remoteKind ?? t("office.common.none"))
                : t("office.chzDocuments.shift", { number: row.shiftNumber }))}
          </span>
          {row.type === "aggregation" && row.shiftNumber !== null && row.productName !== null && (
            <small>{t("office.chzDocuments.shift", { number: row.shiftNumber })}</small>
          )}
          {row.type === "aggregation" && row.level !== null && (
            <small>{t(`office.chz.${row.level}`)}</small>
          )}
          {row.type !== "aggregation" && row.gtin !== null && (
            <small className="font-mono">{row.gtin}</small>
          )}
        </span>
      ),
    },
    {
      key: "state",
      title: t("office.chzDocuments.columns.state"),
      render: (row) => {
        const receipt =
          row.type === "order" &&
          row.state === "ready" &&
          row.receivedCount != null &&
          row.receivedCount > 0;
        if (receipt && row.quantity != null && row.receivedCount === row.quantity) {
          return <ChzState type="order" state="registered" />;
        }
        return <ChzState type={row.type} state={row.state} partial={receipt} />;
      },
    },
    ...(filter.type === "order"
      ? [
          {
            key: "deadline",
            title: t("office.chzDocuments.columns.deadline"),
            render: (row: ChzDocumentRow) => {
              const deadline = codeDeadline(
                row.state,
                row.expiryKind,
                row.expiresAt,
                row.bufferStatus,
                now,
              );
              return "remainingDays" in deadline ? (
                <span className="chz-documents__cell" data-urgent={deadline.remainingDays <= 3}>
                  <small>{t(`office.chzDocuments.deadline.${deadline.kind}`)}</small>
                  <span className="font-mono">{formatDate(deadline.date)}</span>
                </span>
              ) : (
                <span className="chz-documents__muted">{describeDeadline(t, deadline)}</span>
              );
            },
          },
        ]
      : []),
    {
      key: "environment",
      title: t("office.chzDocuments.columns.environment"),
      render: (row) => <Contour environment={row.environment} compact />,
    },
    {
      key: "updatedAt",
      title: t("office.chzDocuments.columns.updatedAt"),
      mono: true,
      render: (row) => (
        <span className="chz-documents__updated">
          <time dateTime={row.updatedAt}>{formatUpdated(row.updatedAt)}</time>
          {rowPath(row) !== null && <span aria-hidden="true">›</span>}
        </span>
      ),
    },
  ];

  const page = documents.data;
  const states =
    filter.type === "order"
      ? DOCUMENT_STATES
      : DOCUMENT_STATES.filter((state) => filter.type === undefined || state !== "ready");
  const content = reversed ? (
    <Alert tone="warn">{t("office.chzDocuments.periodError")}</Alert>
  ) : documents.isPending ? (
    <ListSkeleton />
  ) : documents.isError ? (
    <ListError error={documents.error} onRetry={() => void documents.refetch()} />
  ) : page === undefined ? (
    <ListSkeleton />
  ) : page.rows.length === 0 ? (
    filtered ? (
      <ListNothing onReset={reset} />
    ) : (
      <ListEmpty title={t(`office.chzDocuments.empty.${filter.type ?? "all"}`)} icon="file" />
    )
  ) : (
    <Table
      columns={columns}
      rows={page.rows}
      tableLabel={tableLabel}
      scrollLabel={tableLabel}
      onRowClick={(row) => {
        const path = rowPath(row);
        if (path !== null) void navigate(path, { state: { chzRegistry: previous, rowId: row.id } });
      }}
    />
  );

  return (
    <div className="chz-documents chz-documents--registry">
      <PageHeader
        title={tableLabel}
        actions={
          access.allowed && (
            <>
              <ChzSyncButton />
              <NewOrderLink to={`${DOCUMENTS_PATH}/new`} state={{ chzRegistry: previous }}>
                {t("office.chzDocuments.newOrder")}
              </NewOrderLink>
            </>
          )
        }
      />
      {access.notice}
      <DataTabs
        label={tableLabel}
        items={TABS.map((id) => ({ id, label: t(`office.chzDocuments.tabs.${id}`), panelId }))}
        activeId={filter.type ?? "all"}
        onChange={(tab) => {
          const next = new URLSearchParams(params);
          if (tab === "all") next.delete("tab");
          else next.set("tab", tab);
          next.delete("page");
          if (tab === "aggregation" || tab === "production") {
            if (next.get("state") === "ready" || next.get("state") === "cancelled")
              next.delete("state");
          }
          setParams(next, { replace: true });
        }}
      />
      <div
        id={panelId}
        role="tabpanel"
        aria-label={t(`office.chzDocuments.tabs.${filter.type ?? "all"}`)}
        className="chz-documents__registry-panel"
      >
        <div className="chz-documents__filters">
          <Input
            type="search"
            aria-label={t("office.chzDocuments.search")}
            placeholder={t("office.chzDocuments.search")}
            prefix={<OfficeIcon name="search" size={19} />}
            value={search}
            onChange={(event) => update("q", event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") settleSearch(search);
            }}
          />
          <Select
            aria-label={t("office.chzDocuments.columns.state")}
            value={filter.state ?? ""}
            options={[
              { value: "", label: t("office.chzDocuments.allStates") },
              ...states.map((value) => ({
                value,
                label: registryStateLabel(t, filter.type ?? "aggregation", value),
              })),
            ]}
            onValueChange={(value) => update("state", value)}
          />
          <Select
            aria-label={t("office.chzDocuments.columns.environment")}
            value={filter.environment ?? ""}
            options={[
              { value: "", label: t("office.chzDocuments.allContours") },
              ...ENVIRONMENTS.map((value) => ({ value, label: t(`office.chz.${value}`) })),
            ]}
            onValueChange={(value) => update("environment", value)}
          />
          <details className="chz-documents__period">
            <summary>
              {filter.from === undefined && filter.to === undefined
                ? t("office.chzDocuments.allDates")
                : period}
            </summary>
            <div className="chz-documents__period-content">
              <DateRange
                label={t("office.chzDocuments.period")}
                fromLabel={t("office.chzDocuments.periodFrom")}
                toLabel={t("office.chzDocuments.periodTo")}
                from={filter.from ?? ""}
                to={filter.to ?? ""}
                onFrom={(value) => update("from", value)}
                onTo={(value) => update("to", value)}
              />
            </div>
          </details>
          {filtered && (
            <Button variant="ghost" onClick={reset} icon={<OfficeIcon name="reset" size={18} />}>
              {t("office.common.reset")}
            </Button>
          )}
        </div>
        <ListCard>
          {content}
          {!reversed && page !== undefined && page.total > 0 && (
            <div className="chz-documents__pager">
              <span aria-live="polite">
                {t("office.chzDocuments.total", { count: count(page.total) })}
              </span>
              {page.pageCount > 1 && (
                <nav
                  aria-label={t("office.chzDocuments.pager")}
                  className="chz-documents__pager-actions"
                >
                  <Button
                    size="compact"
                    variant="secondary"
                    disabled={page.page <= 1}
                    onClick={() => update("page", String(page.page - 1))}
                  >
                    {t("office.chzDocuments.previous")}
                  </Button>
                  <span>
                    {page.page} / {page.pageCount}
                  </span>
                  <Button
                    size="compact"
                    variant="secondary"
                    disabled={page.page >= page.pageCount}
                    onClick={() => update("page", String(page.page + 1))}
                  >
                    {t("office.chzDocuments.next")}
                  </Button>
                </nav>
              )}
            </div>
          )}
        </ListCard>
      </div>
    </div>
  );
}
