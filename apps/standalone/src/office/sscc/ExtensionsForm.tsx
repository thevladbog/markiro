import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@markiro/ui";
import { ssccExtensionsUpdate } from "../../host/requests.js";
import { HostError } from "../../host/client.js";
import { ssccExtensionsSchema, type SsccExtensions, type SsccState } from "../../host/protocol.js";
import { alertFailure, type AlertFailure } from "../form-errors.js";
import { useOfficeMutation } from "../office-query.js";
import { WriteFailureAlert } from "../page-state.js";

interface Props {
  digits: SsccExtensions;
  rev: number;
  onSaved: (state: SsccState) => void;
  onReload: () => void;
  onSubmitStart: () => void;
}

export function ExtensionsForm({ digits, rev, onSaved, onReload, onSubmitStart }: Props) {
  const { t } = useTranslation();
  const [values, setValues] = useState({ box: String(digits.box), pallet: String(digits.pallet) });
  const [error, setError] = useState<{ kind: keyof SsccExtensions; message: string } | null>(null);
  const [failure, setFailure] = useState<AlertFailure | null>(null);
  const update = useOfficeMutation((api, token, next: SsccExtensions) =>
    api.putSsccExtensions(token, ssccExtensionsUpdate(next, rev)),
  );
  const submit = async () => {
    onSubmitStart();
    setFailure(null);
    const parsed = ssccExtensionsSchema.safeParse({
      box: Number(values.box),
      pallet: Number(values.pallet),
    });
    for (const kind of ["box", "pallet"] as const) {
      if (!/^\d$/.test(values[kind])) {
        setError({ kind, message: t("office.sscc.badDigit") });
        return;
      }
    }
    if (!parsed.success) {
      setError({ kind: "pallet", message: t("office.sscc.sameDigits") });
      return;
    }
    try {
      onSaved(await update.mutateAsync(parsed.data));
    } catch (cause) {
      if (
        cause instanceof HostError &&
        cause.code === "conflict" &&
        cause.details.constraint === "sscc_extensions_in_use"
      ) {
        setFailure({ kind: "alert", message: "office.sscc.extensionsLocked" });
        onReload();
      } else {
        setFailure(
          cause instanceof HostError && cause.details.constraint === "sscc_range_overlap"
            ? { kind: "alert", message: "office.counterparties.sscc.overlap" }
            : alertFailure(cause),
        );
      }
    }
  };
  return (
    <form
      className="standalone-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      noValidate
    >
      <WriteFailureAlert failure={failure} onReload={onReload} />
      <div className="office-form-row">
        {(["box", "pallet"] as const).map((kind) => (
          <Input
            key={kind}
            mono
            inputMode="numeric"
            label={t(kind === "box" ? "office.sscc.boxDigit" : "office.sscc.palletDigit")}
            value={values[kind]}
            onChange={(event) => {
              setValues({ ...values, [kind]: event.target.value });
              setError(null);
            }}
            {...(error?.kind === kind ? { error: error.message } : {})}
          />
        ))}
      </div>
      <div className="standalone-form__actions">
        <Button
          type="submit"
          loading={update.isPending}
          disabled={values.box === String(digits.box) && values.pallet === String(digits.pallet)}
        >
          {t("office.sscc.saveDigits")}
        </Button>
      </div>
    </form>
  );
}
