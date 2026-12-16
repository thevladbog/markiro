import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ssccSerialCapacity } from "@markiro/domain";
import { Checkbox, Input, Select } from "@markiro/ui";
import type { CounterpartyRecord, CounterpartySsccInput } from "../../host/protocol.js";
import { issuerPrefix, parsePrefixList, THIRTEEN_DIGITS } from "../../lib/rules.js";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { LoadError } from "../page-state.js";

const kinds = ["box", "pallet"] as const;

/** A draft is scoped to the real range, so changing a digit cannot copy a
 * typed start into a different counter. An untouched number is never sent. */
export function useCounterpartySscc(record: CounterpartyRecord | null, gln: string, gs1: string) {
  const { t } = useTranslation();
  const old = record?.sscc;
  const locked = record?.ssccLocked === true;
  const [enabled, setEnabled] = useState(!!old);
  const [choice, choose] = useState(old?.issuerPrefix);
  const [digits, setDigits] = useState({
    box: String(old?.box ?? 0),
    pallet: String(old?.pallet ?? 1),
  });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const state = useOfficeQuery(officeKeys.sscc, (api, token) => api.getSscc(token), { enabled });
  const prefixes = parsePrefixList(gs1).filter((p) => /^\d{4,12}$/.test(p));
  const derived = THIRTEEN_DIGITS.test(gln.trim()) ? issuerPrefix(gln.trim()) : "";
  const options = Array.from(new Set([...prefixes, ...(derived ? [derived] : [])])).map(
    (value) => ({
      value,
      label: value === derived ? t("office.counterparties.sscc.fromGln", { prefix: value }) : value,
    }),
  );
  const prefix = choice ?? (prefixes.length > 1 ? "" : (prefixes[0] ?? derived));
  const validPrefix = options.some((o) => o.value === prefix);
  const same = digits.box === digits.pallet;
  const draft: CounterpartySsccInput = {
    issuerPrefix: prefix,
    box: Number(digits.box),
    pallet: Number(digits.pallet),
  };
  const max = validPrefix ? ssccSerialCapacity(prefix) - 1 : 0;
  let changed =
    !old || old.issuerPrefix !== prefix || old.box !== draft.box || old.pallet !== draft.pallet;
  let valid = validPrefix && state.isSuccess && !same;
  const rows = kinds.map((kind) => {
    const box = kind === "box";
    const text = digits[kind];
    const digitValid = /^\d$/.test(text);
    const counter = state.data?.counters.find(
      (c) => c.issuerPrefix === prefix && c.extension === draft[kind],
    );
    const min = counter?.nextSerial ?? (box ? 1 : 0);
    const key = prefix + "/" + text;
    const value = edits[key] ?? String(min);
    const number = Number(value);
    const exhausted = validPrefix && min > max;
    const invalid = !/^\d+$/.test(value) || number < min || number > max;
    if (!digitValid || (invalid && !exhausted)) changed = true;
    const unchangedExhausted =
      exhausted &&
      old?.issuerPrefix === prefix &&
      old[kind] === draft[kind] &&
      edits[key] === undefined;
    if (
      !digitValid ||
      (invalid && !unchangedExhausted) ||
      (counter?.counterpartyLocked && number !== min)
    )
      valid = false;
    if (number !== min) {
      changed = true;
      draft[box ? "boxNextSerial" : "palletNextSerial"] = number;
      if (counter) draft[box ? "boxRev" : "palletRev"] = counter.rev;
    }
    const error = !digitValid
      ? t("office.sscc.badDigit")
      : same && !box
        ? t("office.sscc.sameDigits")
        : undefined;
    const hint =
      !locked && counter?.counterpartyLocked
        ? t("office.counterparties.sscc.sharedLock")
        : t("office.counterparties.sscc.limits", { min, max });
    return (
      <div key={kind} className="office-form-row">
        <Input
          mono
          inputMode="numeric"
          label={t(box ? "office.sscc.boxDigit" : "office.sscc.palletDigit")}
          disabled={locked}
          value={text}
          onChange={(event) => setDigits({ ...digits, [kind]: event.target.value })}
          {...(error ? { error } : {})}
        />
        <Input
          mono
          inputMode="numeric"
          label={t(
            box ? "office.counterparties.sscc.boxNext" : "office.counterparties.sscc.palletNext",
          )}
          disabled={
            locked ||
            counter?.counterpartyLocked ||
            exhausted ||
            !validPrefix ||
            !digitValid ||
            !state.isSuccess
          }
          value={validPrefix && digitValid && state.isSuccess ? value : ""}
          onChange={(event) => setEdits({ ...edits, [key]: event.target.value })}
          {...(validPrefix && digitValid && state.isSuccess
            ? invalid
              ? { error: exhausted ? t("office.sscc.exhausted") : hint }
              : { hint }
            : {})}
        />
      </div>
    );
  });
  const dirty = !locked && (enabled ? changed : !!old);
  const input = dirty ? (enabled ? draft : null) : undefined;
  const fields = (
    <div className="standalone-form">
      <Checkbox
        label={t("office.counterparties.sscc.title")}
        checked={enabled}
        disabled={locked}
        onCheckedChange={setEnabled}
      />
      {locked && <p className="office-note">{t("office.counterparties.sscc.locked")}</p>}
      {enabled && (
        <>
          <p className="office-note">{t("office.counterparties.sscc.info")}</p>
          <Select
            label={t("office.counterparties.sscc.prefix")}
            options={options}
            disabled={locked}
            value={validPrefix ? prefix : ""}
            onValueChange={choose}
            placeholder={t("office.counterparties.sscc.choose")}
            {...(!validPrefix ? { error: t("office.counterparties.sscc.choose") } : {})}
          />
          {state.isError ? (
            <LoadError error={state.error} onRetry={() => void state.refetch()} />
          ) : state.isPending ? (
            <p>{t("office.counterparties.sscc.loading")}</p>
          ) : (
            rows
          )}
          <p className="office-note">{t("office.counterparties.sscc.range")}</p>
        </>
      )}
    </div>
  );
  return { fields, input, dirty, invalid: enabled && (!validPrefix || (dirty && !valid)) };
}
