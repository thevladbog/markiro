import { encodeMonoRaster, type MonoRaster, type RollPosition } from "@markiro/domain";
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
import { fittingTemplates } from "../template-options.js";
import type { LabelTemplateSummary } from "../../host/protocol.js";
import type { PoolDetail, PoolShiftLabel } from "../../host/pools.js";
import { paintMonoRaster } from "../../labels/sheet-render.js";
import { useTemplates, useTemplateLayout } from "../catalog-queries.js";
import { FormDialog } from "../FormDialog.js";
import { useLabelOutput } from "../LabelOutput.js";
import { useOfficeSession } from "../office-session.js";
import { fieldNumber, poolError, poolName, printable } from "./pool-model.js";
import {
  isSimpleSscc,
  poolTemplate,
  prepareLayout,
  type Kind,
  renderPoolLabel,
  sameRoll,
  savedPoolLabel,
  sendRoll,
  simpleSscc,
  type RollDelivery,
} from "./pool-print.js";

const printers = createTauriHardware();
const windows = createTauriWindowsPrinting();

// Both hooks stay mounted so narrowing a range and widening it again keeps
// each choice. Only kinds still going to the printer need a layout and proof.
function usePoolTemplate(
  kind: Kind,
  labels: RollPosition[],
  pool: PoolDetail,
  shift: PoolShiftLabel | null,
  templates: LabelTemplateSummary[] | undefined,
  queue: string,
  dpi: 203 | 300 | undefined,
) {
  const { t } = useTranslation();
  const sample = labels.find((label) => label.kind === kind);
  const [selected, select] = useState<string>();
  // On older hosts the list has no field dependencies. All standard box
  // and pallet templates need product data, even the ones without dates.
  const saved = shift
    ? fittingTemplates(templates, kind, shift.product.chzProductGroupCode)
    : (templates ?? []).filter(
        (s) => s.enabled && s.purpose === kind && !(s.requiresShiftData ?? s.stock),
      );
  const preferred = kind === "box" ? shift?.boxTemplateId : shift?.palletTemplateId;
  const frozen = kind === "box" ? shift?.boxTemplate : shift?.palletTemplate;
  // A deleted/changed catalog entry must not replace the layout issued with this roll.
  // A dedicated roll without evidence needs an explicit SSCC-only choice.
  const template =
    selected ??
    frozen?.id ??
    saved.find((s) => s.id === preferred)?.id ??
    (pool.shiftId ? "" : "compact");
  const useFrozen = frozen && template === frozen.id;
  const chosen = sample && !useFrozen ? saved.find((s) => s.id === template) : undefined;
  const layout = useTemplateLayout(chosen ?? { id: "", rev: 0 }, !!chosen);
  const spec = useFrozen
    ? poolTemplate(frozen.spec, kind, shift)
    : isSimpleSscc(template)
      ? simpleSscc(template, dpi)
      : layout.data?.enabled && layout.data.purpose === kind && layout.data.rev === chosen?.rev
        ? poolTemplate(layout.data.spec, kind, shift)
        : null;
  const proof = useQuery({
    queryKey: [
      "office",
      "pool-preview",
      pool.id,
      kind,
      sample?.sscc,
      shift,
      template,
      chosen?.rev,
      queue,
      dpi,
    ],
    enabled: !!(sample && queue && dpi && spec),
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      if (!sample || !spec || !dpi) throw new Error("invalid preview");
      const prepared = await prepareLayout(spec, shift, sample, template === "landscape75");
      const image = await renderPoolLabel(prepared, dpi, sample.sscc);
      await chzOrderPrint.checkLabel(queue, bytesToBase64(encodeMonoRaster(image)));
      return { image, prepared };
    },
  });
  const title = t(kind === "box" ? "office.pools.boxTemplate" : "office.pools.palletTemplate");
  const options = [
    { value: "compact", label: "SSCC · 58 × 40 " + t("office.pools.mm") },
    { value: "wide", label: "SSCC · 100 × 60 " + t("office.pools.mm") },
    { value: "portrait75", label: t("office.pools.portrait75") },
    { value: "landscape75", label: t("office.pools.landscape75") },
    ...(frozen ? [{ value: frozen.id, label: frozen.name }] : []),
    ...saved.filter((s) => s.id !== frozen?.id).map((s) => ({ value: s.id, label: s.name })),
  ];
  return {
    kind,
    title,
    options,
    template,
    select,
    chosen,
    sample,
    incompatible: !!template && !spec && !layout.isFetching,
    failed: proof.isError,
    ready: !!spec && proof.isSuccess && !proof.isFetching,
    preview: spec ? proof.data : undefined,
  };
}

function LabelPreview({ image, title }: { image: MonoRaster; title: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current) paintMonoRaster(canvas.current, image, 1);
  }, [image]);
  return <canvas className="pool-print-preview" ref={canvas} role="img" aria-label={title} />;
}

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
  const output = useLabelOutput(queue, busy, dpi);
  const templates = useTemplates();
  const shift = savedPoolLabel(pool);
  const box = usePoolTemplate("box", labels, pool, shift, templates.data, queue, dpi);
  const pallet = usePoolTemplate("pallet", labels, pool, shift, templates.data, queue, dpi);
  const slots = [box, pallet].filter((slot) => slot.sample);
  const ready = !!(
    slots.length &&
    output.ready &&
    slots.every((slot) => slot.ready) &&
    !templates.isFetching &&
    support.data &&
    queue &&
    dpi &&
    resolution.isSuccess &&
    queues.isSuccess &&
    !queues.isFetching &&
    !resolution.isFetching
  );
  async function submit() {
    if (!ready || busy || !dpi) return;
    setFailure("");
    setSent(0);
    cancel.current = false;
    try {
      const fresh = await session.call((token) => session.api.getPool(token, pool.id));
      if (!sameRoll(pool, fresh)) {
        setFailure("office.pools.printChanged");
        return;
      }
      for (const { chosen } of slots) {
        if (!chosen) continue;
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
        { box: box.preview?.prepared, pallet: pallet.preview?.prepared },
        dpi,
        (printer, page, name) =>
          windows.printWindowsRaster(printer, page, name, undefined, output.raw),
        setSent,
        () => cancel.current,
      );
      if (result.sent > 0) output.remember();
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
      width={pool.boxes > 0 && pool.pallets > 0 && !repeat ? 760 : 640}
      submitLabel={t("office.chzDocuments.print.send")}
      submitDisabled={!ready || busy}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className={repeat ? "pool-fields" : "pool-fields pool-printer-range"}>
        <Select
          label={t("office.chzDocuments.print.queue")}
          value={queue}
          placeholder={t("office.chzDocuments.print.chooseQueue")}
          options={options}
          disabled={busy || !options.length}
          onValueChange={setPrinter}
        />
        {!repeat && (
          <>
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
          </>
        )}
      </div>
      {output.fields}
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
      {!valid ? (
        <Alert tone="warn">
          {t("office.pools.printRange", { max: positions.length, limit: MAX_PRINT_CODES })}
        </Alert>
      ) : (
        <div className="pool-line pool-line--split">
          {" "}
          <strong>{t("office.pools.toPrint", { count: labels.length })}</strong>{" "}
          {output.description && <span className="office-note">{output.description}</span>}
        </div>
      )}
      {valid && labels.length < end - start + 1 && (
        <Alert tone="warn">{t("office.pools.skip")}</Alert>
      )}
      {shift && (
        <div className="pool-preview-context">
          <strong>
            {t("office.pools.shift", { number: shift.number })} ·{" "}
            {shift.product.printName ?? shift.product.name}
          </strong>
          <div className="office-note">
            {t("office.pools.plannedBoxCapacity", { units: shift.boxCapacity })}
            {pallet.sample &&
              t("office.pools.palletCapacity", {
                boxes: shift.palletBoxCapacity,
                units: shift.boxCapacity * (shift.palletBoxCapacity ?? 0),
              })}
          </div>
        </div>
      )}
      {templates.isError && <Alert tone="warn">{t("office.pools.templatesFailed")}</Alert>}
      {!pool.shiftId && <p className="office-note">{t("office.pools.generalPrint")}</p>}
      {pool.shiftId && !shift && (
        <Alert tone="warn">
          {t(
            pool.shiftLabel === null || pool.hasShiftLabel === false
              ? "office.pools.noShiftData"
              : "office.pools.unconfirmedShiftData",
          )}
        </Alert>
      )}
      <div className="pool-fields pool-templates">
        {slots.map((slot) => (
          <div key={slot.kind} className="pool-template">
            <Select
              label={slot.title}
              placeholder={t("office.shifts.fields.templatePlaceholder")}
              value={slot.template}
              disabled={busy}
              onValueChange={slot.select}
              options={slot.options}
            />
            {slot.incompatible && (
              <Alert tone="warn">
                {t(shift ? "office.pools.shiftIncompatible" : "office.pools.incompatible")}
              </Alert>
            )}
            {slot.failed && <Alert tone="error">{t("office.pools.checkPrinter")}</Alert>}
            {slot.preview && <LabelPreview image={slot.preview.image} title={slot.title} />}
          </div>
        ))}
      </div>
      {slots.some((slot) => slot.template === "compact") && (
        <p className="office-note">{t("office.pools.trial")}</p>
      )}
      {slots.some((slot) => slot.template === "portrait75") && (
        <p className="office-note">{t("office.pools.portraitTrial")}</p>
      )}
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
