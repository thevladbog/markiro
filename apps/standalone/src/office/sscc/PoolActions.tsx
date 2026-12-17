import { useState } from "react";
import { useTranslation } from "react-i18next";
import { rollPages, type RollPosition } from "@markiro/domain";
import { Alert, Button, Input, RadioGroup, Select } from "@markiro/ui";

import type { PoolAction, PoolDetail } from "../../host/pools.js";
import type { OfficeShift } from "../../host/protocol.js";
import { FormDialog } from "../FormDialog.js";
import { useOfficeFiles } from "../exports/office-files-context.js";
import type { SavedFolder } from "../exports/office-files.js";
import { saveRoll } from "../exports/sscc-roll.js";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { useOfficeSession } from "../office-session.js";
import {
  compatible,
  fieldNumber,
  physicalCount,
  poolError,
  portion,
  printable,
  type Registry,
} from "./pool-model.js";

interface ActionProps {
  onClose: () => void;
  apply: (action: PoolAction) => Promise<void>;
  failure: unknown;
}

function Failure({ error }: { error: unknown }) {
  const { t } = useTranslation();
  return error ? <Alert tone="error">{t(poolError(error))}</Alert> : null;
}

export function SavedRoll({ saved }: { saved: SavedFolder }) {
  const { t } = useTranslation();
  const files = useOfficeFiles();
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <Alert
        tone="ok"
        action={
          <Button
            variant="secondary"
            size="compact"
            onClick={() => {
              setError(null);
              void files.open(saved.segments).catch(setError);
            }}
          >
            {t("office.exports.openFolder")}
          </Button>
        }
      >
        {t("office.pools.saveSuccess", { path: saved.path })}
      </Alert>
      <Failure error={error} />
    </>
  );
}

/** Same module widths as the exported PDF. SVG is a preview only. */
export function LabelSample({ label }: { label: RollPosition }) {
  const [page] = rollPages([label]);
  if (!page) return null;
  let x = 0;
  const bars = page.widths.map((width, i) => {
    const start = x;
    x += width;
    return i % 2 === 0 ? <rect key={i} x={start} y={0} width={width} height={59} /> : null;
  });
  return (
    <div className="pool-label">
      <svg viewBox="-38 0 232 59" aria-hidden="true" fill="currentColor">
        {bars}
      </svg>
      <span>(00){label.sscc}</span>
    </div>
  );
}

export function PoolSpoil({
  verify = false,
  label,
  apply,
  failure,
  onClose,
}: ActionProps & { label: RollPosition; verify?: boolean }) {
  const { t } = useTranslation();
  return (
    <FormDialog
      title={t(verify ? "office.pools.verify" : "office.pools.spoil") + " · " + label.sscc}
      submitVariant="destructive"
      submitLabel={t(verify ? "office.pools.verify" : "office.pools.spoil")}
      onClose={onClose}
      onSubmit={() => apply({ action: verify ? "verify" : "spoil", sscc: label.sscc })}
    >
      <LabelSample label={label} />
      <Alert tone="warn">{t(verify ? "office.pools.verifyHint" : "office.pools.spoilHint")}</Alert>
      <Failure error={failure} />
    </FormDialog>
  );
}

export function PoolProgress({
  pool,
  positions,
  apply,
  failure,
  onClose,
}: ActionProps & { pool: PoolDetail; positions: RollPosition[] }) {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const position = fieldNumber(value);
  const total = positions.length;
  const next = positions[position];
  const valid = position > pool.printed && position <= total;
  return (
    <FormDialog
      title={t("office.pools.progress")}
      submitLabel={t("office.pools.saveProgress")}
      submitDisabled={!valid}
      onClose={onClose}
      onSubmit={async () => {
        if (valid) await apply({ action: "printed", position });
      }}
    >
      <p className="office-note">{t("office.pools.progressHint")}</p>
      <Input
        label={t("office.pools.lastPrinted")}
        inputMode="numeric"
        mono
        value={value}
        onChange={(event) => setValue(event.target.value)}
        hint={t("office.pools.between", { from: pool.printed + 1, to: total })}
      />
      {valid && (
        <Alert tone="ok">
          {t("office.pools.printed", { done: position, total })}
          {next && (
            <p>
              {t("office.pools.resume", { from: position + 1 })} · {next.sscc}
            </p>
          )}
        </Alert>
      )}
      <Failure error={failure} />
    </FormDialog>
  );
}

export function PoolAssignment({
  pool,
  registry,
  shift,
  apply,
  failure,
  onClose,
}: ActionProps & { pool: PoolDetail; registry: Registry; shift: OfficeShift | null }) {
  const { t } = useTranslation();
  const license = useOfficeQuery(officeKeys.license, (api, token) => api.getLicense(token), {
    staleTime: 15000,
  });
  const shifts = shift
    ? [shift]
    : registry.shifts.filter(
        (s) =>
          s.status !== "closed" &&
          (compatible(pool, s, registry, "box") || compatible(pool, s, registry, "pallet")),
      );
  const warehouse = !shift && !pool.shiftId && pool.pallets > 0;
  const [target, setTarget] = useState(shift?.id ?? (warehouse ? "warehouse" : ""));
  const current = shifts.find((s) => s.id === target);
  const [deviceId, setDevice] = useState("");
  const [start, setStart] = useState("1");
  const [end, setEnd] = useState("");
  const from = fieldNumber(start);
  const to = fieldNumber(end);
  const items = portion(pool, from, to);
  const allowBoxes = current && compatible(pool, current, registry, "box");
  const allowPallets = current
    ? compatible(pool, current, registry, "pallet")
    : target === "warehouse" && warehouse;
  const validRange =
    items.length > 0 &&
    items.every(
      (i) =>
        i.status === "free" &&
        (i.kind === "pallet"
          ? license.data?.features.pallets === true && allowPallets
          : allowBoxes),
    );
  const devices = registry.devices.filter((d) =>
    current ? d.lineId === current.lineId : target === "warehouse" && warehouse,
  );
  const valid = validRange && devices.some((d) => d.id === deviceId);
  const placeholder = { value: "", label: t("office.pools.choose") };
  return (
    <FormDialog
      title={t("office.pools.assignTitle")}
      submitLabel={t("office.pools.assignSubmit")}
      onClose={onClose}
      submitDisabled={!valid}
      onSubmit={async () => {
        if (valid)
          await apply({ action: "assign", deviceId, from, to, shiftId: current?.id ?? null });
      }}
    >
      <Select
        label={t("office.pools.assignment")}
        value={target}
        onValueChange={(value) => {
          setTarget(value);
          setDevice("");
        }}
        disabled={!!shift}
        options={[
          ...(!shift && !warehouse ? [placeholder] : []),
          ...(warehouse ? [{ value: "warehouse", label: t("office.pools.warehouse") }] : []),
          ...shifts.map((s) => ({
            value: s.id,
            label: t("office.pools.shift", { number: s.number }),
          })),
        ]}
      />
      <Select
        label={t("office.pools.device")}
        value={deviceId}
        onValueChange={setDevice}
        disabled={!devices.length}
        options={[
          placeholder,
          ...devices.map((d) => ({ value: d.id, label: d.name + " · " + d.id.slice(0, 8) })),
        ]}
      />
      {target && !devices.length && <Alert tone="warn">{t("office.pools.noDevice")}</Alert>}
      <div className="pool-fields">
        <Input
          label={t("office.pools.first")}
          inputMode="numeric"
          mono
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
        <Input
          label={t("office.pools.last")}
          inputMode="numeric"
          mono
          value={end}
          onChange={(e) => setEnd(e.target.value)}
        />
      </div>
      <p className="office-note">
        {t("office.pools.between", { from: 1, to: physicalCount(pool) })}
      </p>
      {validRange ? (
        <strong>{t("office.pools.assignmentCount", { count: items.length })}</strong>
      ) : (
        <Alert tone={end ? "error" : "info"}>{t("office.pools.range")}</Alert>
      )}
      <Alert tone="warn">{t("office.pools.assignHint")}</Alert>
      <Failure error={failure} />
    </FormDialog>
  );
}

interface ExportProps extends ActionProps {
  pool: PoolDetail;
  positions: RollPosition[];
  from: number;
  repeat: RollPosition | null;
  onSaved: (saved: SavedFolder) => void;
}
const formats = ["csv", "xlsx", "pdf"] as const;

export function PoolExport({
  pool,
  positions,
  from,
  repeat,
  apply,
  failure,
  onClose,
  onSaved,
}: ExportProps) {
  const { t } = useTranslation();
  const files = useOfficeFiles();
  const session = useOfficeSession();
  const [selected, setSelected] = useState(repeat ? "pdf" : "csv");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const format = formats.find((value) => value === selected) ?? "csv";
  const omitted = new Set(pool.items.filter((item) => !printable(item)).map((item) => item.sscc));
  const labels = repeat
    ? [repeat]
    : positions.filter((label) => label.position >= from && !omitted.has(label.sscc));
  const submit = async () => {
    if (!labels.length || busy) return;
    if (repeat) return apply({ action: "reprint", sscc: repeat.sscc });
    setError(null);
    setBusy(true);
    try {
      const fresh = await session.call((token) => session.api.getPool(token, pool.id));
      if (
        fresh.id !== pool.id ||
        fresh.printed !== pool.printed ||
        fresh.copies !== pool.copies ||
        fresh.items.length !== pool.items.length ||
        fresh.items.some(
          (item, index) =>
            item.sscc !== pool.items[index]?.sscc || item.status !== pool.items[index]?.status,
        )
      ) {
        setError(new Error("changed"));
        return;
      }
      onSaved(await saveRoll(files, fresh, format, { from }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormDialog
      title={
        repeat
          ? t("office.pools.repeat") + " · " + repeat.sscc
          : t("office.pools.export") + " · " + pool.id.slice(0, 8)
      }
      width={640}
      submitDisabled={!labels.length}
      submitLabel={t("office.pools.save", { format: format.toUpperCase() })}
      onClose={onClose}
      onSubmit={submit}
    >
      {!repeat && (
        <RadioGroup
          className="pool-options"
          disabled={busy}
          label={t("office.pools.format")}
          value={format}
          onValueChange={setSelected}
          options={formats.map((value) => ({ value, label: t("office.pools." + value) }))}
        />
      )}
      <div className="pool-line">
        {!repeat && <span>{t("office.pools.from", { position: from })}</span>}
        <strong>{t("office.pools.labels", { count: labels.length })}</strong>
      </div>
      {format === "pdf" ? (
        labels[0] && <LabelSample label={labels[0]} />
      ) : (
        <div className="pool-preview">
          <span>
            {pool.pallets
              ? "print_order · batch_id · kit_no · kind · copy_no · sscc18 · ai00_sscc"
              : "print_order · batch_id · sscc18 · ai00_sscc"}
          </span>
          <span>batch_id · {pool.id}</span>
          {labels.slice(0, 4).map((p) => (
            <span key={p.position}>
              {[
                p.position,
                ...(p.withPallets ? [p.kit, p.kind, p.copy] : []),
                p.sscc,
                "00" + p.sscc,
              ].join(" · ")}
            </span>
          ))}
        </div>
      )}
      <Alert tone={format === "pdf" ? "warn" : "info"}>
        {t("office.pools." + format + "Hint")}
      </Alert>
      {!repeat && omitted.size > 0 && <Alert tone="warn">{t("office.pools.skip")}</Alert>}
      {(repeat || pool.printed >= from || pool.used > 0) && (
        <Alert tone="warn">{t("office.pools.repeatHint")}</Alert>
      )}
      {error instanceof Error && error.message === "changed" ? (
        <Alert tone="error">{t("office.pools.actualChanged")}</Alert>
      ) : (
        <Failure error={error ?? failure} />
      )}
    </FormDialog>
  );
}
