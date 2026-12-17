import { encodeMonoRaster, type RollPosition } from "@markiro/domain";
import { Alert, Button, Input, Select } from "@markiro/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  bytesToBase64,
  createTauriHardware,
  createTauriWindowsPrinting,
} from "../../hardware/hardware.js";
import { chzOrderPrint, MAX_PRINT_CODES } from "../../host/chz-order-print.js";
import type { PoolDetail } from "../../host/pools.js";
import { paintMonoRaster } from "../../labels/sheet-render.js";
import { useTemplates, useTemplateLayout } from "../catalog-queries.js";
import { FormDialog } from "../FormDialog.js";
import { useOfficeSession } from "../office-session.js";
import { fieldNumber, poolError, poolName, printable } from "./pool-model.js";
import {
  poolTemplate,
  renderPoolLabel,
  sameRoll,
  sendRoll,
  simpleSscc,
  type RollDelivery,
} from "./pool-print.js";

const printers = createTauriHardware();
const windows = createTauriWindowsPrinting();

interface Props {
  pool: PoolDetail;
  positions: RollPosition[];
  from: number;
  repeat: RollPosition | null;
  onClose: () => void;
  onDelivered: (result: RollDelivery) => void;
}

export function PoolPrint({ pool, positions, from, repeat, onClose, onDelivered }: Props) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const [first, setFirst] = useState(String(repeat?.position ?? from));
  const [last, setLast] = useState(
    String(repeat?.position ?? Math.min(positions.length, from + MAX_PRINT_CODES - 1)),
  );
  const [printer, setPrinter] = useState<string>();
  const [template, setTemplate] = useState("compact");
  const [failure, setFailure] = useState("");
  const [sent, setSent] = useState<number | null>(null);
  const cancel = useRef(false);
  useEffect(() => {
    cancel.current = false;
    return () => {
      cancel.current = true;
    };
  }, []);
  const busy = sent !== null;

  const start = fieldNumber(first);
  const end = fieldNumber(last);
  const valid =
    start >= 1 && end >= start && end <= positions.length && end - start < MAX_PRINT_CODES;
  const excluded = new Set(pool.items.filter((item) => !printable(item)).map((item) => item.sscc));
  const labels = valid
    ? positions.slice(start - 1, end).filter((label) => !excluded.has(label.sscc))
    : [];
  const sample = labels[0];

  const support = useQuery({
    queryKey: ["local", "chz-print", "windows"],
    queryFn: windows.supportsWindowsPrinting,
  });
  const queues = useQuery({
    queryKey: ["local", "chz-print", "queues"],
    queryFn: printers.listUsbPrinters,
    enabled: support.data === true,
  });
  const options = queues.data?.map(({ name }) => ({ value: name, label: name })) ?? [];
  // A refresh may reorder printers. It must not move this roll to another queue.
  const firstQueue = options[0]?.value;
  useEffect(() => {
    if (firstQueue) setPrinter((current) => current ?? firstQueue);
  }, [firstQueue]);
  const queue = options.find((option) => option.value === printer)?.value ?? "";
  const resolution = useQuery({
    queryKey: ["local", "chz-print", "dpi", queue],
    queryFn: () => chzOrderPrint.dpi(queue),
    enabled: !!queue && support.data === true,
    retry: false,
  });
  const dpi = resolution.data;
  const templates = useTemplates();
  const saved = (templates.data ?? []).filter(
    (s) => s.enabled && s.purpose !== "product_duplicate",
  );
  const chosen = saved.find((s) => s.id === template);
  const layout = useTemplateLayout(chosen ?? { id: "", rev: 0 }, !!chosen);
  const spec =
    template === "compact" || template === "wide"
      ? simpleSscc(template === "wide")
      : layout.data?.enabled && layout.data.rev === chosen?.rev
        ? poolTemplate(layout.data.spec)
        : null;
  const proof = useQuery({
    queryKey: ["office", "pool-preview", pool.id, sample?.sscc, template, chosen?.rev, queue, dpi],
    enabled: !!(sample && queue && dpi && spec),
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      if (!sample || !spec || !dpi) throw new Error("invalid preview");
      const image = await renderPoolLabel(spec, dpi, sample.sscc);
      await chzOrderPrint.checkLabel(queue, bytesToBase64(encodeMonoRaster(image)));
      return image;
    },
  });
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current && proof.data) paintMonoRaster(canvas.current, proof.data, 1);
  }, [proof.data]);
  const ready = !!(
    sample &&
    spec &&
    support.data &&
    queue &&
    dpi &&
    resolution.isSuccess &&
    queues.isSuccess &&
    !queues.isFetching &&
    !resolution.isFetching &&
    proof.isSuccess &&
    !proof.isFetching
  );
  async function submit() {
    if (!ready || busy || !dpi || !spec || !sample) return;
    setFailure("");
    setSent(0);
    cancel.current = false;
    try {
      const fresh = await session.call((token) => session.api.getPool(token, pool.id));
      if (!sameRoll(pool, fresh)) {
        setFailure("office.pools.printChanged");
        return;
      }
      if (chosen) {
        const current = await session.call((token) => session.api.getTemplate(token, chosen.id));
        if (!current.enabled || current.rev !== chosen.rev) {
          setFailure("office.pools.printChanged");
          return;
        }
      }
      if (repeat) {
        await session.call((token) =>
          session.api.changePool(token, pool.id, { action: "reprint", sscc: repeat.sscc }),
        );
      }
      const result = await sendRoll(
        labels,
        queue,
        spec,
        dpi,
        windows.printWindowsRaster,
        setSent,
        () => cancel.current,
      );
      onDelivered(result);
    } catch (error) {
      setFailure(poolError(error));
    } finally {
      setSent(null);
    }
  }
  return (
    <FormDialog
      title={t("office.pools.print") + " · " + poolName(pool)}
      width={640}
      submitLabel={t("office.chzDocuments.print.send")}
      submitDisabled={!ready || busy}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="pool-fields">
        <Select
          label={t("office.chzDocuments.print.queue")}
          value={queue}
          placeholder={t("office.chzDocuments.print.chooseQueue")}
          options={options}
          disabled={busy || !options.length}
          onValueChange={setPrinter}
        />
        <Select
          label={t("office.chzDocuments.print.template")}
          value={template}
          disabled={busy}
          onValueChange={setTemplate}
          options={[
            { value: "compact", label: "SSCC · 58 × 40 " + t("office.pools.mm") },
            { value: "wide", label: "SSCC · 100 × 60 " + t("office.pools.mm") },
            ...saved.map((s) => ({ value: s.id, label: s.name })),
          ]}
        />
      </div>
      {dpi && <span className="office-note">{t("office.chzDocuments.print.driver", { dpi })}</span>}
      {support.isError ||
      support.data === false ||
      queues.isError ||
      (queues.isSuccess && !options.length) ||
      resolution.isError ||
      (!queue && printer) ? (
        <Alert
          tone="warn"
          action={
            <Button
              type="button"
              disabled={busy}
              variant="secondary"
              onClick={() => {
                if (!support.data) void support.refetch();
                else void queues.refetch();
                if (queue) void resolution.refetch();
              }}
            >
              {t("office.common.retry")}
            </Button>
          }
        >
          {t(
            resolution.isError
              ? "office.chzDocuments.print.errors.chz_print_dpi"
              : printer && !queue
                ? "office.chzDocuments.print.queueUnavailable"
                : "office.chzDocuments.print.noPrinters",
            { queue: printer },
          )}
        </Alert>
      ) : null}
      {!repeat && (
        <div className="pool-fields">
          <Input
            label={t("office.pools.first")}
            inputMode="numeric"
            value={first}
            disabled={busy}
            onChange={(event) => setFirst(event.target.value)}
          />
          <Input
            label={t("office.pools.last")}
            inputMode="numeric"
            value={last}
            disabled={busy}
            onChange={(event) => setLast(event.target.value)}
          />
        </div>
      )}
      {!valid ? (
        <Alert tone="warn">
          {t("office.pools.printRange", { max: positions.length, limit: MAX_PRINT_CODES })}
        </Alert>
      ) : (
        <strong>{t("office.pools.toPrint", { count: labels.length })}</strong>
      )}
      {valid && labels.length < end - start + 1 && (
        <Alert tone="warn">{t("office.pools.skip")}</Alert>
      )}
      {templates.isError && <Alert tone="warn">{t("office.pools.templatesFailed")}</Alert>}
      {!spec && !layout.isFetching && <Alert tone="warn">{t("office.pools.incompatible")}</Alert>}
      {proof.isError && <Alert tone="error">{t("office.pools.checkPrinter")}</Alert>}
      {proof.data && (
        <canvas
          className="pool-print-preview"
          ref={canvas}
          role="img"
          aria-label={t("office.chzDocuments.print.preview")}
        />
      )}
      {template === "compact" && <p className="office-note">{t("office.pools.trial")}</p>}
      {(repeat || pool.printed >= start || pool.used > 0) && (
        <Alert tone="warn">{t("office.pools.repeatHint")}</Alert>
      )}
      {failure && <Alert tone="error">{t(failure)}</Alert>}
      {busy && (
        <div className="pool-line" role="status">
          {t("office.pools.progressSending", { sent, total: labels.length })}
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              cancel.current = true;
            }}
          >
            {t("office.pools.stop")}
          </Button>
        </div>
      )}
    </FormDialog>
  );
}
