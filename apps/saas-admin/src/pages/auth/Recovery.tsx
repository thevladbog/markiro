import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";
import { z } from "zod";

import { Alert, Button, Input } from "@markiro/ui";

import { useAuthClient } from "../../auth/client.js";
import { clearPlatformChallenge } from "../../auth/challenge.js";
import { platformReturnPath } from "../../auth/return-path.js";
import { AuthFrame } from "./AuthFrame.js";

type RecoveryStep = "verify" | "disable" | "revoke";

function recoverySchema(step: RecoveryStep) {
  return z.object({
    code: step === "verify" ? z.string().trim().min(1) : z.string(),
    password: step !== "revoke" ? z.string().min(8) : z.string(),
  });
}

export function Recovery() {
  const { t } = useTranslation();
  const auth = useAuthClient();
  const navigate = useNavigate();
  const returnPath = platformReturnPath(useLocation().state);
  const [step, setStep] = useState<RecoveryStep>("verify");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(recoverySchema(step)),
    defaultValues: { code: "", password: "" },
  });

  const submit = form.handleSubmit(async ({ code, password }) => {
    setSubmitError(null);
    // A verified backup code is spent. Retry only the unfinished request on this page.
    let pending = step;
    try {
      if (pending === "verify") {
        const verified = await auth.twoFactor.verifyBackupCode({ code, trustDevice: false });
        if (verified.error || !verified.data) {
          if (verified.error?.code === "INVALID_TWO_FACTOR_COOKIE") {
            clearPlatformChallenge();
            void navigate("/login", {
              replace: true,
              state: { from: returnPath, challengeExpired: true },
            });
            return;
          }
          setSubmitError("auth.recovery.error");
          return;
        }
        pending = "disable";
      }
      if (pending === "disable") {
        const disabled = await auth.twoFactor.disable({ password });
        if (disabled.error || !disabled.data?.status) {
          setStep(pending);
          form.reset();
          setSubmitError("auth.recovery.disableError");
          return;
        }
        pending = "revoke";
      }
      const revoked = await auth.revokeOtherSessions();
      if (revoked.error || !revoked.data?.status) {
        setStep(pending);
        form.reset();
        setSubmitError("auth.recovery.revokeError");
        return;
      }
      clearPlatformChallenge();
      form.reset();
      void navigate("/two-factor?mode=enroll", {
        replace: true,
        state: { recoveryComplete: true, from: returnPath },
      });
    } catch {
      setStep(pending);
      form.reset();
      setSubmitError(
        pending === "revoke" ? "auth.recovery.revokeError" : "auth.boundary.networkBody",
      );
    }
  });

  return (
    <AuthFrame
      title={t("auth.recovery.title")}
      description={step === "verify" ? t("auth.recovery.body") : undefined}
    >
      {submitError ? <Alert tone="error">{t(submitError)}</Alert> : null}
      <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        {step === "verify" ? (
          <Input
            label={t("auth.recovery.code")}
            type="password"
            autoComplete="one-time-code"
            mono
            {...(form.formState.errors.code ? { error: t("auth.validation.required") } : {})}
            {...form.register("code")}
          />
        ) : null}
        {step !== "revoke" ? (
          <Input
            label={t("auth.password")}
            type="password"
            autoComplete="current-password"
            {...(form.formState.errors.password ? { error: t("auth.validation.password") } : {})}
            {...form.register("password")}
          />
        ) : null}
        {step !== "revoke" ? <Alert tone="warn">{t("auth.recovery.warning")}</Alert> : null}
        <Button type="submit" fullWidth loading={form.formState.isSubmitting}>
          {t(step === "verify" ? "auth.recovery.submit" : "panelState.retry")}
        </Button>
      </form>
      <Link
        className="auth-link"
        to="/login"
        state={{ from: returnPath }}
        onClick={clearPlatformChallenge}
      >
        {t("auth.recovery.back")}
      </Link>
    </AuthFrame>
  );
}
