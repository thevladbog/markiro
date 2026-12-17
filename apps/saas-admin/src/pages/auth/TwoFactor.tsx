import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { z } from "zod";

import { Alert, Button, Input } from "@markiro/ui";

import { useAuthClient } from "../../auth/client.js";
import { clearPlatformChallenge, isPlatformChallengePending } from "../../auth/challenge.js";
import { platformReturnPath } from "../../auth/return-path.js";
import { AuthFrame } from "./AuthFrame.js";
import { OneTimeCode } from "./OneTimeCode.js";

const codeSchema = z.object({ code: z.string().regex(/^\d{6}$/) });
const passwordSchema = z.object({ password: z.string().min(8) });

type EnrollmentSecrets = { totpURI: string; backupCodes: string[] };

export function TwoFactor() {
  const { t } = useTranslation();
  const auth = useAuthClient();
  const session = auth.useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const returnPath = platformReturnPath(location.state);
  const [searchParams] = useSearchParams();
  const mode =
    searchParams.get("mode") === "challenge" || isPlatformChallengePending()
      ? "challenge"
      : "enroll";
  const [enrollment, setEnrollment] = useState<EnrollmentSecrets | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const codeForm = useForm<z.infer<typeof codeSchema>>({
    resolver: zodResolver(codeSchema),
    defaultValues: { code: "" },
  });
  const passwordForm = useForm<z.infer<typeof passwordSchema>>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { password: "" },
  });
  const state: unknown = location.state;
  const recoveryNotice =
    state !== null &&
    typeof state === "object" &&
    "recoveryComplete" in state &&
    state.recoveryComplete === true;

  const beginEnrollment = passwordForm.handleSubmit(async ({ password }) => {
    setSubmitError(null);
    try {
      const result = await auth.twoFactor.enable({ password });
      if (!result.data || result.error) {
        setSubmitError("auth.twoFactor.enrollmentError");
        return;
      }
      setEnrollment(result.data);
    } catch {
      setSubmitError("auth.boundary.networkBody");
    } finally {
      passwordForm.reset();
    }
  });

  const verify = codeForm.handleSubmit(async ({ code }) => {
    setSubmitError(null);
    try {
      const result = await auth.twoFactor.verifyTotp({ code, trustDevice: false });
      if (result.error) {
        if (result.error.code === "INVALID_TWO_FACTOR_COOKIE") {
          clearPlatformChallenge();
          void navigate("/login", {
            replace: true,
            state: { from: returnPath, challengeExpired: true },
          });
          return;
        }
        codeForm.resetField("code");
        codeForm.setError("code", { type: "server" }, { shouldFocus: true });
        return;
      }
      clearPlatformChallenge();
      codeForm.reset();
      await session.refetch?.();
      setEnrollment(null);
      void navigate(returnPath, { replace: true });
    } catch {
      setSubmitError("auth.boundary.networkBody");
    }
  });

  const challenge = mode === "challenge";
  return (
    <AuthFrame
      title={t(challenge ? "auth.twoFactor.code" : "auth.twoFactor.enrollTitle")}
      description={
        challenge
          ? t("auth.twoFactor.challengeBody")
          : enrollment
            ? undefined
            : t("auth.twoFactor.enrollBody")
      }
      wide={!challenge && Boolean(enrollment)}
    >
      {recoveryNotice && !challenge && !enrollment ? (
        <Alert tone="info">{t("auth.recovery.completed")}</Alert>
      ) : null}
      {!challenge && enrollment ? <Enrollment enrollment={enrollment} /> : null}
      {submitError ? <Alert tone="error">{t(submitError)}</Alert> : null}
      {!challenge && !enrollment ? (
        <form className="auth-form" onSubmit={(event) => void beginEnrollment(event)} noValidate>
          <Input
            label={t("auth.password")}
            type="password"
            autoComplete="current-password"
            {...(passwordForm.formState.errors.password
              ? { error: t("auth.validation.password") }
              : {})}
            {...passwordForm.register("password")}
          />
          <Button type="submit" fullWidth loading={passwordForm.formState.isSubmitting}>
            {t("auth.twoFactor.createKey")}
          </Button>
        </form>
      ) : (
        <form className="auth-form auth-verify" onSubmit={(event) => void verify(event)} noValidate>
          {!challenge ? <h2>{t("auth.twoFactor.code")}</h2> : null}
          <OneTimeCode control={codeForm.control} />
          <Button type="submit" fullWidth loading={codeForm.formState.isSubmitting}>
            {t(challenge ? "auth.login.submit" : "auth.twoFactor.verify")}
          </Button>
        </form>
      )}
      {challenge ? (
        <div className="auth-links">
          <Link className="auth-link" to="/recovery" state={{ from: returnPath }}>
            {t("auth.twoFactor.useBackup")}
          </Link>
          <Link
            className="auth-link auth-link--muted"
            to="/login"
            state={{ from: returnPath }}
            onClick={clearPlatformChallenge}
          >
            {t("auth.twoFactor.cancel")}
          </Link>
        </div>
      ) : null}
    </AuthFrame>
  );
}

function Enrollment({ enrollment }: { enrollment: EnrollmentSecrets }) {
  const { t } = useTranslation();
  const key = URL.canParse(enrollment.totpURI)
    ? new URL(enrollment.totpURI).searchParams.get("secret")
    : null;
  return (
    <section className="enrollment" aria-label={t("auth.twoFactor.secretSurface")}>
      <div>
        <h2>{t("auth.twoFactor.scan")}</h2>
        <p>{t("auth.twoFactor.manualHelp")}</p>
        <QRCodeSVG
          className="enrollment-qr"
          value={enrollment.totpURI}
          size={184}
          level="M"
          marginSize={4}
          role="img"
          aria-label={t("auth.twoFactor.qrAlt")}
        />
        <details>
          <summary>{t("auth.twoFactor.manualTitle")}</summary>
          {key ? (
            <>
              <p>{t("auth.twoFactor.secretLabel")}</p>
              <code>{key}</code>
            </>
          ) : null}
          <p>{t("auth.twoFactor.uriLabel")}</p>
          <code>{enrollment.totpURI}</code>
        </details>
      </div>
      <div>
        <h2>{t("auth.twoFactor.backupTitle")}</h2>
        <p>{t("auth.twoFactor.keyOnce")}</p>
        <ul className="backup-codes">
          {enrollment.backupCodes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
