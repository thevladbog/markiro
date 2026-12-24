import { encodeMonoRaster } from "@markiro/domain";
import { Alert, Button, Card, DataTabs, Input, PageHeader, Select } from "@markiro/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  bytesToBase64,
  createTauriHardware,
  createTauriWindowsPrinting,
} from "../../../hardware/hardware.js";
import { ChzError } from "../../../host/chz-aggregation.js";
import type { ChzOrder } from "../../../host/chz-documents.js";
import {
  chzOrderPrint,
  MAX_PRINT_CODES,
  printTemplateSchema,
  type PrintRange,
  type PrintResult,
  type PrintTemplate,
} from "../../../host/chz-order-print.js";
import { HostError } from "../../../host/client.js";
import { paintMonoRaster } from "../../../labels/sheet-render.js";
import { useLabelOutput } from "../../LabelOutput.js";
import { useOfficeQuery } from "../../office-query.js";
import { useOfficeSession } from "../../office-session.js";
import { documentNumber } from "./model.js";
import { encodeOrderLabels, LABEL_SIZES, printRange, renderOrderLabel } from "./print-label.js";

const printersApi = createTauriHardware();
const windows = createTauriWindowsPrinting();
const keys = printTemplateSchema.options;
const initialQuantity = 300;

export function printHistoryKey(order: ChzOrder) {
  return ["office", "chz-order-print", order.id, order.epoch];
}

export function printErrorCode(error: unknown): string {
  if (error instanceof ChzError) return error.code;
  if (error instanceof HostError && error.kind === "api") {
    const details = error.details;
    if (typeof details.constraint === "string") return details.constraint;
  }
  return "generic";
}

function useLabelPreview(
  order: ChzOrder,
  first: number | undefined,
  template: PrintTemplate,
  dpi: 203 | 300,
) {
  const code = useOfficeQuery(
    [...printHistoryKey(order), "preview-code", first],
    (api, token) => api.getChzOrderPrintCodes(token, order.id, { first: first ?? 1, quantity: 1 }),
    { enabled: first !== undefined },
  );
  const firstCode = code.data?.[0];
  const preview = useQuery({
    queryKey: [...printHistoryKey(order), "preview", first, template, dpi],
    queryFn: () => (firstCode ? renderOrderLabel(order, firstCode, template, dpi) : null),
    enabled: firstCode !== undefined,
    retry: false,
  });
  return { image: preview.data, failed: preview.isError || code.isError };
}

function LabelPreview({
  first,
  template,
  image,
  failed,
}: {
  first: number | undefined;
  template: PrintTemplate;
} & ReturnType<typeof useLabelPreview>) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current && image) paintMonoRaster(canvas.current, image, 1);
  }, [image]);
  const [width, height] = LABEL_SIZES[template];
  return (
    <Card
      title={t("office.chzDocuments.print.preview")}
      titleAs="h2"
      className="chz-print__preview"
    >
      {first !== undefined && <p>{t("office.chzDocuments.print.previewOf", { first })}</p>}
      <div className="chz-print__preview-paper">
        {image ? (
          <canvas
            ref={canvas}
            role="img"
            aria-label={t("office.chzDocuments.print.preview")}
            className={template === "round20_v1" ? "chz-print__round-preview" : undefined}
          />
        ) : (
          <p>
            {t(
              first === undefined
                ? "office.chzDocuments.print.selectRange"
                : failed
                  ? "office.chzDocuments.print.errors.chz_print_artifact"
                  : "office.chzDocuments.print.loadingPreview",
            )}
          </p>
        )}
      </div>
      <span>{t("office.chzDocuments.print.size", { width, height })}</span>
    </Card>
  );
}

export function ChzOrderPrintForm({
  order,
  preset,
  onClose,
  onResult,
}: {
  order: ChzOrder;
  preset: (PrintRange & { template?: PrintTemplate; queue?: string }) | undefined;
  onClose: () => void;
  onResult: (result: PrintResult) => void;
}) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const panel = useId();
  const [mode, setMode] = useState<"printer" | "pdf">("printer");
  const [first, setFirst] = useState(String(preset?.first ?? 1));
  const [quantity, setQuantity] = useState(
    String(preset?.quantity ?? Math.min(order.receivedCount, initialQuantity)),
  );
  const [template, setTemplate] = useState<PrintTemplate>(preset?.template ?? "product_v1");
  const [chosenQueue, setChosenQueue] = useState(preset?.queue);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);

  const support = useQuery({
    queryKey: ["local", "chz-print", "windows"],
    queryFn: windows.supportsWindowsPrinting,
  });
  const supported = support.data === true;
  const pdf = mode === "pdf" || support.data === false;
  const queues = useQuery({
    queryKey: ["local", "chz-print", "queues"],
    queryFn: printersApi.listUsbPrinters,
    enabled: supported && !pdf,
  });
  const firstQueue = queues.data?.[0]?.name;
  useEffect(() => {
    if (firstQueue !== undefined) setChosenQueue((current) => current ?? firstQueue);
  }, [firstQueue]);
  const queueNames = queues.data?.map(({ name }) => name) ?? [];
  const queueUnavailable =
    queues.isSuccess && chosenQueue !== undefined && !queueNames.includes(chosenQueue);
  const queue = chosenQueue !== undefined && queueNames.includes(chosenQueue) ? chosenQueue : "";
  const resolution = useQuery({
    queryKey: ["local", "chz-print", "dpi", queue],
    queryFn: () => chzOrderPrint.dpi(queue),
    enabled: supported && !pdf && queue !== "",
    retry: false,
  });
  const dpi = pdf ? 300 : resolution.data;
  const output = useLabelOutput(queue, busy, dpi);
  const range = printRange(first, quantity, order.receivedCount);
  const preview = useLabelPreview(order, range?.first, template, dpi ?? 300);
  const proof = useQuery({
    queryKey: [...printHistoryKey(order), "preflight", range?.first, template, dpi, queue],
    queryFn: () => {
      if (!preview.image) throw new ChzError("chz_print_artifact");
      return chzOrderPrint.checkLabel(queue, bytesToBase64(encodeMonoRaster(preview.image)));
    },
    enabled: !pdf && dpi !== undefined && queue !== "" && Boolean(preview.image),
    retry: false,
  });
  const duplicate = useOfficeQuery(
    [...printHistoryKey(order), "range", range],
    (api, token) => api.getChzOrderPrintHistory(token, order.id, range ?? {}),
    { enabled: !pdf && range !== null },
  );
  const prior = duplicate.data?.rangeConfirmedCount ?? 0;
  const canOutput =
    pdf || (output.ready && proof.isSuccess && duplicate.isSuccess && !duplicate.isFetching);
  const maximum = Math.min(order.receivedCount, MAX_PRINT_CODES);
  const templateOptions = keys.map((value) => ({
    value,
    label: `${t(`office.chzDocuments.print.templates.${value}`)} (${t(
      "office.chzDocuments.print.size",
      {
        width: LABEL_SIZES[value][0],
        height: LABEL_SIZES[value][1],
      },
    )})`,
  }));

  async function submit() {
    if (sending.current || range === null || dpi === undefined || !canOutput) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const codes = await session.call((token) =>
        session.api.getChzOrderPrintCodes(token, order.id, range),
      );
      if (codes.length !== range.quantity) throw new ChzError("chz_print_range");
      const pages = await encodeOrderLabels(order, codes, template, dpi).catch(() => {
        throw new ChzError("chz_print_artifact");
      });
      const result = await session.call((token) =>
        session.api.outputChzOrderPrint(token, order.id, {
          id: crypto.randomUUID(),
          epoch: order.epoch,
          first: range.first,
          queue: pdf ? null : queue,
          ...(!pdf && output.raw ? { raw: output.raw } : {}),
          expectedConfirmedCount: pdf ? null : prior,
          template,
          pages,
        }),
      );
      if (!pdf && result.state === "queued") output.remember();
      if (
        result.state === "failed" &&
        result.error !== null &&
        result.error !== "chz_print_unrecorded"
      ) {
        setError(result.error);
        if (result.error === "chz_print_history_changed") await duplicate.refetch();
      } else {
        onResult(result);
      }
    } catch (failure) {
      setError(printErrorCode(failure));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="ghost" className="chz-documents__back" onClick={onClose} disabled={busy}>
        {t("office.chzDocuments.print.back", { number: documentNumber(order.id, "order") })}
      </Button>
      <PageHeader
        title={t("office.chzDocuments.print.title")}
        description={order.productName || order.gtin}
      />
      {error !== undefined && (
        <Alert tone="error">
          {t(`office.chzDocuments.print.errors.${error}`, {
            defaultValue: t("office.chzDocuments.print.errors.generic"),
          })}
        </Alert>
      )}
      <div className="chz-documents__columns chz-print__columns">
        <Card className="chz-documents__card">
          <DataTabs
            label={t("office.chzDocuments.print.output")}
            activeId={pdf ? "pdf" : "printer"}
            items={[
              {
                id: "printer",
                label: t("office.chzDocuments.print.printer"),
                panelId: panel,
                disabled: busy || !supported,
              },
              {
                id: "pdf",
                label: t("office.chzDocuments.print.pdf"),
                panelId: panel,
                disabled: busy,
              },
            ]}
            onChange={(option) => {
              setError(undefined);
              setMode(option === "pdf" ? "pdf" : "printer");
            }}
          />
          <div className="chz-print__section" role="tabpanel" id={panel}>
            <h2>{t("office.chzDocuments.print.range")}</h2>
            <div className="chz-print__fields">
              <Input
                label={t("office.chzDocuments.print.first")}
                value={first}
                inputMode="numeric"
                maxLength={8}
                disabled={busy}
                onChange={(event) => setFirst(event.target.value)}
              />
              <Input
                label={t("office.chzDocuments.print.quantity")}
                value={quantity}
                inputMode="numeric"
                maxLength={8}
                disabled={busy}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </div>
            <p aria-live="polite">
              {range === null
                ? t("office.chzDocuments.print.rangeLimit", {
                    maximum,
                    received: order.receivedCount,
                  })
                : t("office.chzDocuments.print.rangeHint", {
                    first: range.first,
                    last: range.first + range.quantity - 1,
                    received: order.receivedCount,
                  })}
            </p>
            {!pdf && range !== null && duplicate.isError && (
              <Alert tone="error">
                {t("office.chzDocuments.print.errors.chz_print_history_unavailable")}
                <Button variant="secondary" size="compact" onClick={() => void duplicate.refetch()}>
                  {t("office.common.retry")}
                </Button>
              </Alert>
            )}
            {!pdf && duplicate.isSuccess && prior > 0 && (
              <Alert tone="warn">{t("office.chzDocuments.print.repeat", { count: prior })}</Alert>
            )}
          </div>
          <div className="chz-print__section">
            <Select
              label={t("office.chzDocuments.print.template")}
              value={template}
              options={templateOptions}
              disabled={busy}
              onValueChange={setTemplate}
            />
            {pdf ? (
              <p>{t("office.chzDocuments.print.pdfHint")}</p>
            ) : (
              <>
                <Select
                  label={t("office.chzDocuments.print.queue")}
                  value={queue}
                  options={queueNames}
                  placeholder={t("office.chzDocuments.print.chooseQueue")}
                  onValueChange={(value) => {
                    setError(undefined);
                    setChosenQueue(value);
                  }}
                  disabled={busy || queueNames.length === 0}
                />
                {queueUnavailable && (
                  <Alert tone="warn">
                    {t("office.chzDocuments.print.queueUnavailable", { queue: chosenQueue })}
                  </Alert>
                )}
                {output.fields}
                {output.description && <p>{output.description}</p>}
                {proof.isError && (
                  <Alert tone="error">
                    {t(`office.chzDocuments.print.errors.${printErrorCode(proof.error)}`, {
                      defaultValue: t("office.chzDocuments.print.errors.generic"),
                    })}
                    <Button variant="secondary" size="compact" onClick={() => void proof.refetch()}>
                      {t("office.common.retry")}
                    </Button>
                  </Alert>
                )}
                {(queues.isError ||
                  resolution.isError ||
                  (queues.isSuccess && queueNames.length === 0)) && (
                  <Alert tone="warn">
                    {t(
                      resolution.isError
                        ? "office.chzDocuments.print.errors.chz_print_dpi"
                        : "office.chzDocuments.print.noPrinters",
                    )}
                    <div className="chz-documents__actions">
                      <Button
                        variant="secondary"
                        size="compact"
                        onClick={() => {
                          void queues.refetch();
                          if (queue) void resolution.refetch();
                        }}
                      >
                        {t("office.common.retry")}
                      </Button>
                    </div>
                  </Alert>
                )}
              </>
            )}
          </div>
        </Card>
        <LabelPreview first={range?.first} template={template} {...preview} />
      </div>
      <footer className="chz-print__footer">
        <strong>
          {range === null
            ? ""
            : t("office.chzDocuments.print.summary", {
                first: range.first,
                last: range.first + range.quantity - 1,
                count: range.quantity,
              })}
        </strong>
        <div className="chz-documents__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("office.common.cancel")}
          </Button>
          <Button
            loading={busy}
            disabled={range === null || dpi === undefined || !canOutput}
            onClick={() => void submit()}
          >
            {t(pdf ? "office.chzDocuments.print.savePdf" : "office.chzDocuments.print.send")}
          </Button>
        </div>
      </footer>
    </>
  );
}
