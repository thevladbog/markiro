import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SHIFT_EXPORT_FORMATS } from "@markiro/domain";
import { Alert, Button, Input } from "@markiro/ui";
import type { OfficeShift, ShiftExportRows } from "../../host/protocol.js";
import { FormDialog } from "../FormDialog.js";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { useOfficeSession } from "../office-session.js";
import { LoadError, PageLoading } from "../page-state.js";
import { notClosedParticipants } from "../shifts/participation.js";
import { LabelSample, SavedRoll } from "../sscc/PoolActions.js";
import { fieldNumber, poolError } from "../sscc/pool-model.js";
import { shiftExportSnapshot } from "./export-source.js";
import { useOfficeFiles } from "./office-files-context.js";
import type { SavedFolder } from "./office-files.js";
import { actualPositions, saveActualRoll } from "./sscc-roll.js";

export function readyForFinalExport(shift: OfficeShift) {
  return (
    shift.status === "closed" &&
    !shift.totals.openBoxes &&
    !shift.totals.openPallets &&
    !notClosedParticipants(shift).length
  );
}

function labels(rows: ShiftExportRows, copies: number) {
  const format = SHIFT_EXPORT_FORMATS.find((f) => f.id === "shift_csv_boxes");
  if (!format || !shiftExportSnapshot(rows, format, new Date().toISOString()).ok) return [];
  try {
    return actualPositions(rows, copies);
  } catch {
    return [];
  }
}

interface ActualProps {
  rows: ShiftExportRows;
  disabled: boolean;
  clear: boolean;
  refresh: () => void;
}

/** Separate from the normal export formats. A physical reprint never creates packages. */
export function ActualRoll({ rows, disabled, clear, refresh }: ActualProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<SavedFolder | null>(null);
  return (
    <div className="office-stack">
      <Button
        variant="secondary"
        disabled={disabled}
        onClick={() => {
          setSaved(null);
          setOpen(true);
        }}
      >
        {t("office.pools.actual")}
      </Button>
      {saved && <SavedRoll saved={saved} />}
      {open && (
        <ActualDialog
          rows={rows}
          clear={clear}
          onSaved={(result) => {
            setOpen(false);
            setSaved(result);
          }}
          onClose={() => setOpen(false)}
          refresh={() => {
            setOpen(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function ActualDialog({
  rows,
  clear,
  refresh,
  onClose,
  onSaved,
}: Omit<ActualProps, "disabled"> & {
  onClose: () => void;
  onSaved: (result: SavedFolder) => void;
}) {
  const { t } = useTranslation();
  const session = useOfficeSession();
  const files = useOfficeFiles();
  const id = rows.shift.id;
  const shift = useOfficeQuery(officeKeys.shift(id), (api, token) => api.getShift(token, id));
  const [copyText, setCopyText] = useState("2");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pallets = rows.shift.palletsEnabled;
  const copies = pallets ? fieldNumber(copyText) : 0;
  const valid = !pallets || (copies > 0 && copies <= 10);
  const positions = useMemo(() => (valid ? labels(rows, copies) : []), [valid, rows, copies]);
  const ready =
    !!shift.data &&
    shift.isSuccess &&
    readyForFinalExport(shift.data) &&
    clear &&
    positions.length > 0 &&
    positions.length <= 100000;
  const submit = async () => {
    if (!ready || error || saving) return;
    setSaving(true);
    setError(null);
    try {
      const [current, conflicts, fresh] = await Promise.all([
        session.call((token) => session.api.getShift(token, id)),
        session.call((token) =>
          session.api.listConflicts(token, { shiftId: id, reviewed: false, page: 1 }),
        ),
        session.call((token) => session.api.getShiftExportSource(token, id)),
      ]);
      if (!readyForFinalExport(current) || conflicts.total > 0) {
        setError("office.pools.actualBlocked");
        return;
      }
      const updated = labels(fresh, copies);
      if (
        fresh.shift.id !== id ||
        fresh.shift.palletsEnabled !== rows.shift.palletsEnabled ||
        updated.length !== positions.length ||
        updated.some((p, i) => p.sscc !== positions[i]?.sscc) ||
        fresh.shift.lateDataAt !== rows.shift.lateDataAt
      ) {
        setError("office.pools.actualChanged");
        return;
      }
      onSaved(await saveActualRoll(files, fresh, copies));
    } catch (e) {
      setError(poolError(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <FormDialog
      title={t("office.pools.actual")}
      submitDisabled={!ready || !!error}
      submitLabel={t("office.pools.save", { format: "PDF" })}
      onClose={onClose}
      onSubmit={submit}
    >
      <p className="office-note">{t("office.pools.actualHint")}</p>
      {pallets && (
        <Input
          disabled={saving}
          mono
          inputMode="numeric"
          label={t("office.pools.copies")}
          value={copyText}
          onChange={(event) => setCopyText(event.target.value)}
        />
      )}
      {shift.isPending ? (
        <PageLoading />
      ) : shift.isError ? (
        <LoadError error={shift.error} onRetry={() => void shift.refetch()} />
      ) : !valid || positions.length > 100000 ? (
        <Alert tone="error">{t("office.pools.actualLimit")}</Alert>
      ) : !ready || error ? (
        <Alert
          tone="error"
          action={
            <Button variant="secondary" onClick={refresh}>
              {t("office.pools.reload")}
            </Button>
          }
        >
          {t(error ?? "office.pools.actualBlocked")}
        </Alert>
      ) : (
        <>
          <strong>{t("office.pools.pages", { count: positions.length })}</strong>
          {positions[0] && <LabelSample label={positions[0]} />}
          <p>{t("office.pools.pdfHint")}</p>
          <Alert tone="warn">{t("office.pools.repeatHint")}</Alert>
        </>
      )}
    </FormDialog>
  );
}
