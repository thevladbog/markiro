import { useId, useState } from "react";
import { useController, type Control } from "react-hook-form";
import { useTranslation } from "react-i18next";

export function OneTimeCode({ control }: { control: Control<{ code: string }> }) {
  const { t } = useTranslation();
  const { field, fieldState } = useController({ control, name: "code" });
  const [caret, setCaret] = useState(0);
  const errorId = useId();
  const error = fieldState.error;
  const active = Math.min(caret, field.value.length, 5);
  return (
    <div className="auth-code">
      <div className="auth-code__row">
        <input
          {...field}
          type="password"
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-label={t("auth.twoFactor.code")}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text/plain").replace(/\s/g, "");
            if (/^\d{6}$/.test(pasted)) {
              event.preventDefault();
              field.onChange(pasted);
              setCaret(pasted.length);
            }
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onChange={(event) => {
            const value = event.currentTarget.value.replace(/\s/g, "");
            if (/^\d{0,6}$/.test(value)) {
              setCaret(event.currentTarget.selectionStart ?? value.length);
              field.onChange(value);
            }
          }}
        />
        {Array.from({ length: 6 }, (_, index) => (
          <span key={index} aria-hidden="true" data-active={index === active}>
            {index < field.value.length ? "•" : ""}
          </span>
        ))}
      </div>
      {error ? (
        <p id={errorId} role="alert">
          {t(error.type === "server" ? "auth.twoFactor.codeError" : "auth.validation.code")}
        </p>
      ) : null}
    </div>
  );
}
