import { PRINTER_OUTPUT_MODES, type PrinterOutputMode } from "@markiro/domain";
import { Select } from "@markiro/ui";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { rawLabelSchema, type RawLabel } from "../hardware/hardware.js";

type Choice = { outputMode: PrinterOutputMode | ""; language: RawLabel["language"] | "" };
const driver: Choice = { outputMode: "", language: "" };

function readChoice(key: string): Choice {
  try {
    return rawLabelSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? "null")).data ?? driver;
  } catch {
    return driver;
  }
}

/** Both office print forms use the same local preference. Never infer a language from a queue name. */
export function useLabelOutput(queue: string, busy: boolean, dpi: 203 | 300 | undefined) {
  const { t } = useTranslation();
  const key = "markiro.office.labelOutput.v1:" + queue;
  const saved = useMemo(() => readChoice(key), [key]);
  const [draft, setDraft] = useState<{ key: string; choice: Choice }>();
  const { outputMode, language } = draft?.key === key ? draft.choice : saved;
  const raw = outputMode && language ? { outputMode, language } : undefined;
  const disabled = busy || !queue;
  function remember() {
    // Only after the spooler accepted a label, never on a cancelled dialog or a PDF export.
    try {
      if (raw) localStorage.setItem(key, JSON.stringify(raw));
      else localStorage.removeItem(key);
    } catch {
      // Storage may be disabled. The completed print must still be reported.
    }
  }
  const fields = (
    <div className="office-label-output">
      <Select<Choice["outputMode"]>
        label={t("floor.setup.printers.editor.outputMode")}
        value={outputMode}
        options={[
          { value: "", label: t("office.chzDocuments.print.driverMode") },
          ...PRINTER_OUTPUT_MODES.map((value) => ({
            value,
            label: t(`floor.setup.printers.editor.outputModes.${value}`),
          })),
        ]}
        disabled={disabled}
        onValueChange={(mode) =>
          setDraft({ key, choice: mode ? { outputMode: mode, language } : driver })
        }
      />
      {outputMode && (
        <Select<Choice["language"]>
          label={t("floor.setup.printers.editor.language")}
          placeholder={t("office.chzDocuments.print.chooseLanguage")}
          value={language}
          options={[
            { value: "zpl", label: "ZPL" },
            { value: "tspl", label: "TSPL" },
          ]}
          disabled={disabled}
          onValueChange={(value) => setDraft({ key, choice: { outputMode, language: value } })}
        />
      )}
      {outputMode && <p className="office-note">{t("office.chzDocuments.print.rawHint")}</p>}
    </div>
  );
  const description =
    dpi &&
    (outputMode
      ? t("office.chzDocuments.print.direct", { dpi })
      : t("office.chzDocuments.print.driver", { dpi }));
  return { fields, ready: !!queue && (!outputMode || !!raw), raw, remember, description };
}
