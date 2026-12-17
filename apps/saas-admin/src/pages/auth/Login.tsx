import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";
import { z } from "zod";

import { Alert, Button, Input } from "@markiro/ui";

import { useAuthClient } from "../../auth/client.js";
import { clearPlatformChallenge, markPlatformChallengePending } from "../../auth/challenge.js";
import { platformReturnPath } from "../../auth/return-path.js";
import { AuthFrame } from "./AuthFrame.js";

const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});
type LoginValues = z.infer<typeof loginSchema>;

export function Login() {
  const { t } = useTranslation();
  const auth = useAuthClient();
  const session = auth.useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const state: unknown = location.state;
  const expired =
    state !== null &&
    typeof state === "object" &&
    "challengeExpired" in state &&
    state.challengeExpired === true;
  const returnPath = platformReturnPath(location.state);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  const submit = form.handleSubmit(async (values) => {
    setSubmitError(null);
    try {
      const result = await auth.signIn.email(values);
      if (result.error) {
        clearPlatformChallenge();
        setSubmitError("auth.login.error");
        return;
      }
      if (result.data?.twoFactorRedirect) {
        markPlatformChallengePending();
        void navigate("/two-factor?mode=challenge", { replace: true, state: { from: returnPath } });
        return;
      }
      clearPlatformChallenge();
      await session.refetch?.();
      void navigate(returnPath, { replace: true });
    } catch {
      setSubmitError("auth.boundary.networkBody");
    }
  });

  return (
    <AuthFrame title={t("auth.login.title")} description={t("auth.login.subtitle")}>
      {expired && !submitError ? <Alert tone="warn">{t("auth.login.expired")}</Alert> : null}
      {submitError ? <Alert tone="error">{t(submitError)}</Alert> : null}
      <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        <Input
          label={t("auth.email")}
          type="email"
          autoComplete="username"
          {...(form.formState.errors.email ? { error: t("auth.validation.email") } : {})}
          {...form.register("email")}
        />
        <Input
          label={t("auth.password")}
          type="password"
          autoComplete="current-password"
          {...(form.formState.errors.password ? { error: t("auth.validation.required") } : {})}
          {...form.register("password")}
        />
        <Button type="submit" fullWidth loading={form.formState.isSubmitting}>
          {t("auth.login.submit")}
        </Button>
      </form>
      <Link className="auth-link" to="/recovery" state={{ from: returnPath }}>
        {t("auth.login.recovery")}
      </Link>
    </AuthFrame>
  );
}
