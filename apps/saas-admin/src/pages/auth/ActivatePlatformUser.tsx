import { zodResolver } from "@hookform/resolvers/zod";
import { useLayoutEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { z } from "zod";

import { Button, Input } from "@markiro/ui";
import { platformAuthContracts } from "@markiro/platform-contracts";

import { platformApiFetch } from "../../api/client.js";
import { AuthFrame } from "./AuthFrame.js";

const activationSchema = z
  .object({
    password: platformAuthContracts.activationComplete.body.shape.password,
    confirmation: z.string().min(1),
  })
  .refine((value) => value.password === value.confirmation, { path: ["confirmation"] });

type ActivationValues = z.infer<typeof activationSchema>;

function activationTokenFromFragment(): string | null {
  if (typeof window === "undefined" || !window.location.hash.startsWith("#")) return null;
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  return token && token.length >= 16 && token.length <= 512 ? token : null;
}

export function ActivatePlatformUser() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tokenRef = useRef(activationTokenFromFragment());
  const [status, setStatus] = useState<"ready" | "unavailable" | "complete">(
    tokenRef.current ? "ready" : "unavailable",
  );
  const form = useForm<ActivationValues>({
    resolver: zodResolver(activationSchema),
    defaultValues: { password: "", confirmation: "" },
  });

  useLayoutEffect(() => {
    window.history.replaceState(window.history.state, "", "/activate");
    void navigate("/activate", { replace: true });
  }, [navigate]);

  const submit = form.handleSubmit(async ({ password }) => {
    const token = tokenRef.current;
    if (!token) return;
    tokenRef.current = null;
    try {
      await platformApiFetch("/activation/complete", {
        responseSchema: platformAuthContracts.activationComplete.response,
        method: "POST",
        body: JSON.stringify({ token, password }),
      });
      setStatus("complete");
    } catch {
      setStatus("unavailable");
    } finally {
      form.reset();
    }
  });

  if (status !== "ready") {
    const complete = status === "complete";
    return (
      <AuthFrame>
        <div className="auth-copy" role={complete ? "status" : "alert"}>
          <h1>{t(complete ? "auth.activation.successTitle" : "auth.activation.noToken")}</h1>
          <p>{t(complete ? "auth.activation.successBody" : "auth.activation.unavailable")}</p>
        </div>
        <Link className="auth-primary-link" to="/login">
          {t("auth.activation.toLogin")}
        </Link>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title={t("auth.activation.title")} description={t("auth.activation.subtitle")}>
      <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        <Input
          label={t("auth.activation.password")}
          type="password"
          autoComplete="new-password"
          {...(form.formState.errors.password
            ? { error: t("auth.activation.passwordLength") }
            : {})}
          {...form.register("password")}
        />
        <Input
          label={t("auth.activation.confirmation")}
          type="password"
          autoComplete="new-password"
          {...(form.formState.errors.confirmation
            ? { error: t("auth.validation.confirmation") }
            : {})}
          {...form.register("confirmation")}
        />
        <Button
          type="submit"
          fullWidth

          loading={form.formState.isSubmitting}
        >
          {t("auth.activation.submit")}
        </Button>
      </form>
    </AuthFrame>
  );
}
