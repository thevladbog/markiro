import { Alert, Badge, Button, Card, Checkbox, DataTabs, Input, Select, Table } from "@markiro/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  createTauriWindowsPrinting,
  type WindowsJobObservation,
} from "../../../hardware/hardware.js";
import type { ChzOrder } from "../../../host/chz-documents.js";
import {
  PRINT_HISTORY_PAGE,
  type PrintHistoryFilters,
  type PrintJob,
  type PrintRange,
  type PrintTemplate,
} from "../../../host/chz-order-print.js";
import { FormDialog } from "../../FormDialog.js";
import { useOfficeQuery } from "../../office-query.js";
import { useOfficeSession } from "../../office-session.js";
import { LoadError, PageLoading } from "../../page-state.js";
import { printErrorCode, printHistoryKey } from "./ChzOrderPrintForm.js";
import { LABEL_SIZES, printRange } from "./print-label.js";
import { count, formatUpdated } from "./shared.js";

const windows = createTauriWindowsPrinting();

export interface PrintPreset extends PrintRange {
  template?: PrintTemplate;
  queue?: string;
}

export type PrintHistoryView = "codes" | "jobs";

function Confirmation({
  order,
  job,
  onClose,
}: {
  order: ChzOrder;
  job: PrintJob;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const session = useOfficeSession();
  const [first, setFirst] = useState(String(job.nextFirst ?? job.first));
  const [quantity, setQuantity] = useState(String(job.nextQuantity ?? job.quantity));
  const [settled, setSettled] = useState(job.state === "confirmed");
  const [error, setError] = useState<string>();
  const last = job.first + job.quantity - 1;
  const empty = quantity.trim() === "0" && job.confirmedCount === 0;
  const range = empty
    ? { first: job.first, quantity: 0 }
    : printRange(first, quantity, last, job.quantity);
  const valid = range !== null && range.first >= job.first;
  async function submit() {
    if (!range || !valid || !settled) return;
    try {
      await session.call((token) =>
        session.api.confirmChzOrderPrint(token, order.id, {
          id: job.id,
          epoch: order.epoch,
          ...range,
        }),
      );
      void client.invalidateQueries({ queryKey: printHistoryKey(order) });
      onClose();
    } catch (failure) {
      setError(printErrorCode(failure));
    }
  }
  return (
    <FormDialog
      title={t("office.chzDocuments.print.confirmTitle")}
      width={636}
      onClose={onClose}
      onSubmit={submit}
      submitDisabled={!valid || !settled}
      submitLabel={t("office.chzDocuments.print.confirmCount", { count: range?.quantity ?? 0 })}
      alert={
        error === undefined ? undefined : (
          <Alert tone="error">
            {t(`office.chzDocuments.print.errors.${error}`, {
              defaultValue: t("office.chzDocuments.print.errors.generic"),
            })}
          </Alert>
        )
      }
    >
      <p>{t("office.chzDocuments.print.confirmHint", { first: job.first, last })}</p>
      <div className="chz-print__fields">
        <Input
          label={t("office.chzDocuments.print.first")}
          value={first}
          inputMode="numeric"
          disabled={empty}
          onChange={(event) => setFirst(event.target.value)}
        />
        <Input
          label={t("office.chzDocuments.print.printedQuantity")}
          value={quantity}
          inputMode="numeric"
          onChange={(event) => setQuantity(event.target.value)}
        />
      </div>
      {range !== null && valid && (
        <Alert tone="info">
          {t(
            empty
              ? "office.chzDocuments.print.noPrinted"
              : "office.chzDocuments.print.confirmRange",
            {
              first: range.first,
              last: range.first + range.quantity - 1,
            },
          )}
        </Alert>
      )}
      <Checkbox
        label={t("office.chzDocuments.print.settled")}
        checked={settled}
        onCheckedChange={setSettled}
      />
    </FormDialog>
  );
}

function SpoolerCheck({ job }: { job: PrintJob }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<WindowsJobObservation>();
  const [busy, setBusy] = useState(false);
  async function check() {
    if (job.queue === null || job.spoolerId === null || busy) return;
    setBusy(true);
    try {
      setResult(
        await windows.getWindowsPrintJob({
          queue: job.queue,
          jobId: job.spoolerId,
          documentName: `Markiro:${job.id}`,
        }),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <Button variant="secondary" size="compact" loading={busy} onClick={() => void check()}>
        {t("office.chzDocuments.print.checkQueue")}
      </Button>
      {result !== undefined && (
        <p role="status">{t(`office.chzDocuments.print.queueStatus.${result.state}`)}</p>
      )}
    </div>
  );
}

export function ChzOrderPrintHistory({
  order,
  view,
  onChangeView,
  onResume,
}: {
  order: ChzOrder;
  view: PrintHistoryView;
  onChangeView: (view: PrintHistoryView) => void;
  onResume: (range: PrintPreset) => void;
}) {
  const { t } = useTranslation();
  const codesPanel = useId();
  const jobsPanel = useId();
  const [offset, setOffset] = useState(0);
  const [jobOffset, setJobOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "printed" | "unprinted">("all");
  const [confirm, setConfirm] = useState<PrintJob>();
  const filters: PrintHistoryFilters = {
    offset,
    jobOffset,
    search,
    ...(filter === "all" ? {} : { printed: filter === "printed" }),
  };
  const query = useOfficeQuery(
    [...printHistoryKey(order), "history", filters],
    async (api, token) => {
      await api.recoverChzOrderPrint(token, order.id, order.epoch).catch(() => undefined);
      return api.getChzOrderPrintHistory(token, order.id, filters);
    },
    {
      refetchInterval: (history) =>
        history === undefined ||
        history.jobs.some(
          (job) => job.state === "preparing" || (job.state === "unknown" && job.spoolerId === null),
        )
          ? 8000
          : false,
    },
  );
  if (query.isError) return <LoadError error={query.error} onRetry={() => void query.refetch()} />;
  if (query.data === undefined) return <PageLoading />;
  const history = query.data;
  const shownOffset = view === "codes" ? offset : jobOffset;
  const setShownOffset = view === "codes" ? setOffset : setJobOffset;
  const tags = {
    preparing: "warn",
    queued: "info",
    unknown: "warn",
    failed: "error",
    saved: "neutral",
    confirmed: "ok",
  } as const;

  return (
    <div className="chz-print__history">
      <Card className="chz-documents__card">
        <dl className="chz-documents__metrics">
          <div>
            <dt>{t("office.chzDocuments.print.confirmed")}</dt>
            <dd>
              {t("office.chzDocuments.print.confirmedOutOf", {
                printed: count(history.confirmedCount),
                all: count(order.receivedCount),
              })}
            </dd>
          </div>
          <div>
            <dt>{t("office.chzDocuments.print.unconfirmed")}</dt>
            <dd>{count(order.receivedCount - history.confirmedCount)}</dd>
          </div>
          <div>
            <dt>{t("office.chzDocuments.print.firstPrinted")}</dt>
            <dd>
              {history.firstPrintedAt
                ? formatUpdated(history.firstPrintedAt)
                : t("office.common.none")}
            </dd>
          </div>
        </dl>
      </Card>
      <DataTabs
        label={t("office.chzDocuments.print.history")}
        activeId={view}
        items={[
          { id: "codes", label: t("office.chzDocuments.print.byCode"), panelId: codesPanel },
          { id: "jobs", label: t("office.chzDocuments.print.jobs"), panelId: jobsPanel },
        ]}
        onChange={onChangeView}
      />
      {view === "codes" ? (
        <div className="chz-print__history" role="tabpanel" id={codesPanel}>
          <div className="chz-documents__filters">
            <Input
              label={t("office.chzDocuments.print.find")}
              placeholder={t("office.chzDocuments.print.findHint")}
              value={search}
              maxLength={70}
              onChange={(event) => {
                setOffset(0);
                setSearch(event.target.value.replace(/[^\x20-\x7e]/gu, ""));
              }}
            />
            <Select
              label={t("office.chzDocuments.print.tab")}
              value={filter}
              options={[
                { value: "all", label: t("office.chzDocuments.print.all") },
                { value: "printed", label: t("office.chzDocuments.print.confirmed") },
                { value: "unprinted", label: t("office.chzDocuments.print.unconfirmed") },
              ]}
              onValueChange={(value) => {
                setOffset(0);
                setFilter(value);
              }}
            />
          </div>
          <Table
            tableLabel={t("office.chzDocuments.print.byCode")}
            rows={history.codes}
            getRowKey={(code) => code.n}
            empty={t("office.chzDocuments.print.noMatches")}
            columns={[
              { key: "n", title: t("office.chzDocuments.print.number"), mono: true },
              {
                key: "cis",
                title: t("office.chzDocuments.print.cis"),
                mono: true,
                wrap: true,
                render: (code) => <span className="chz-print__cis">{code.cis}</span>,
              },
              {
                key: "firstPrintedAt",
                title: t("office.chzDocuments.print.firstPrinted"),
                wrapTitle: true,
                render: (code) =>
                  code.firstPrintedAt === null
                    ? t("office.chzDocuments.print.unconfirmed")
                    : formatUpdated(code.firstPrintedAt),
              },
              {
                key: "actor",
                title: t("office.chzDocuments.print.actor"),
                render: (code) => code.actor ?? t("office.common.none"),
              },
            ]}
          />
        </div>
      ) : (
        <div className="chz-print__history" role="tabpanel" id={jobsPanel}>
          <Table
            tableLabel={t("office.chzDocuments.print.jobs")}
            rows={history.jobs}
            empty={t("office.chzDocuments.print.noJobs")}
            columns={[
              {
                key: "createdAt",
                title: t("office.chzDocuments.print.timestamp"),
                render: (job) => (
                  <>
                    {formatUpdated(job.createdAt)}
                    <br />
                    {job.actor}
                  </>
                ),
              },
              {
                key: "queue",
                title: t("office.chzDocuments.print.output"),
                wrap: true,
                render: (job) => {
                  const [width, height] = LABEL_SIZES[job.template];
                  return (
                    <>
                      {job.queue ?? t("office.chzDocuments.print.pdf")}
                      <br />
                      <span className="chz-documents__muted">
                        {t(`office.chzDocuments.print.templates.${job.template}`)}{" "}
                        {t("office.chzDocuments.print.size", { width, height })}
                      </span>
                    </>
                  );
                },
              },
              {
                key: "first",
                title: t("office.chzDocuments.print.range"),
                render: (job) => `№ ${job.first}–${job.first + job.quantity - 1}`,
              },
              {
                key: "state",
                title: t("office.chzDocuments.print.result"),
                wrap: true,
                render: (job) => {
                  const canConfirm =
                    job.queue !== null && job.state !== "failed" && job.nextQuantity !== null;
                  const remainder =
                    job.state === "confirmed" &&
                    job.queue !== null &&
                    job.nextFirst !== null &&
                    job.nextQuantity !== null
                      ? {
                          first: job.nextFirst,
                          quantity: job.nextQuantity,
                          template: job.template,
                          queue: job.queue,
                        }
                      : null;
                  return (
                    <div className="chz-print__job">
                      <Badge tone={tags[job.state]}>
                        {t(`office.chzDocuments.print.states.${job.state}`)}
                      </Badge>
                      {job.state === "confirmed" && (
                        <span>
                          {t("office.chzDocuments.print.confirmedOutOf", {
                            printed: job.confirmedCount,
                            all: job.quantity,
                          })}
                        </span>
                      )}
                      <div className="chz-documents__actions">
                        {canConfirm && (
                          <Button
                            variant="secondary"
                            size="compact"
                            onClick={() => setConfirm(job)}
                          >
                            {t("office.chzDocuments.print.confirmTitle")}
                          </Button>
                        )}
                        {job.spoolerId !== null && job.state !== "confirmed" && (
                          <SpoolerCheck job={job} />
                        )}
                        {remainder !== null && (
                          <Button
                            variant="secondary"
                            size="compact"
                            onClick={() => onResume(remainder)}
                          >
                            {t("office.chzDocuments.print.remainder", {
                              first: remainder.first,
                              last: remainder.first + remainder.quantity - 1,
                            })}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                },
              },
            ]}
          />
        </div>
      )}
      {(shownOffset > 0 || (view === "codes" ? history.moreCodes : history.moreJobs)) && (
        <div className="chz-print__pagination">
          <Button
            variant="secondary"
            disabled={shownOffset === 0}
            onClick={() => setShownOffset(Math.max(0, shownOffset - PRINT_HISTORY_PAGE))}
          >
            {t("office.chzDocuments.print.previous")}
          </Button>
          <Button
            variant="secondary"
            disabled={!(view === "codes" ? history.moreCodes : history.moreJobs)}
            onClick={() => setShownOffset(shownOffset + PRINT_HISTORY_PAGE)}
          >
            {t("office.chzDocuments.print.next")}
          </Button>
        </div>
      )}
      {confirm !== undefined && (
        <Confirmation order={order} job={confirm} onClose={() => setConfirm(undefined)} />
      )}
    </div>
  );
}
