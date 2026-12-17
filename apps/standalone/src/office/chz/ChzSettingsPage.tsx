import { Alert, Button, Card, Checkbox, Input, PageHeader, RowActions, Select } from "@markiro/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  chzConnectionSchema,
  type ChzCertificate,
  type ChzConnection,
  type ChzEnvironment,
} from "../../host/chz-aggregation.js";
import { suzConnectionSchema } from "../../host/chz-documents.js";
import "./chz.css";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { useOfficeSession } from "../office-session.js";
import { useChzAccess } from "./access.js";
import {
  chzErrorCode,
  orderErrorText,
  readChzConnection,
  readSuzSettings,
  type SuzSettings,
  saveChzConnection,
  useChzConnectionKey,
} from "./connection.js";

export function ChzSettingsPage() {
  const { t } = useTranslation();
  const access = useChzAccess();
  const session = useOfficeSession();
  const settingsKey = useChzConnectionKey();
  const [values, setValues] = useState<ChzConnection>(
    () =>
      readChzConnection(settingsKey) ?? {
        environment: "sandbox",
        thumbprint: "",
        usePowerOfAttorney: false,
      },
  );
  const [suz, setSuz] = useState<SuzSettings>(() => readSuzSettings(settingsKey));
  const orderSettings = suz[values.environment] ?? { omsId: "", omsConnection: "" };
  const orderInput = {
    omsId: orderSettings.omsId.trim(),
    omsConnection: orderSettings.omsConnection.trim(),
  };
  const orderParsed = suzConnectionSchema.safeParse(orderInput);
  const emptyOrderSettings = orderInput.omsId === "" && orderInput.omsConnection === "";
  const [certificates, setCertificates] = useState<ChzCertificate[]>();
  const [busy, setBusy] = useState<"certificates" | "check" | "checkSuz">();
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; text: string }>();
  const inFlight = useRef(false);
  const organization = useOfficeQuery(officeKeys.org, (api, token) => api.getOrg(token), {
    enabled: access.allowed,
  });
  const parsed = chzConnectionSchema.safeParse(values);
  const options = (certificates ?? []).map((cert) => ({
    value: cert.thumbprint,
    label: t("office.chz.certificateOption", {
      subject: cert.subject,
      expires: new Date(cert.notAfter).toLocaleDateString("ru-RU"),
      thumbprint: cert.thumbprint.slice(-8),
    }),
  }));
  if (values.thumbprint && !options.some((option) => option.value === values.thumbprint)) {
    options.unshift({
      value: values.thumbprint,
      label: t("office.chz.savedCertificate", { thumbprint: values.thumbprint.slice(-8) }),
    });
  }

  function change(update: Partial<ChzConnection>) {
    setValues((current) => ({ ...current, ...update }));
    setFeedback(undefined);
  }

  async function run(kind: "certificates" | "check" | "checkSuz") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    setFeedback(undefined);
    try {
      if (kind === "certificates") {
        const list = await session.call((token) => session.api.chzCertificates(token));
        const usable = list.filter(
          (cert) => cert.hasPrivateKey && Date.parse(cert.notAfter) > Date.now(),
        );
        setCertificates(usable);
        if (!usable.some((cert) => cert.thumbprint === values.thumbprint))
          change({ thumbprint: "" });
      } else if (parsed.success && kind === "check") {
        const connection = parsed.data;
        await session.call((token) => session.api.chzCheckConnection(token, connection));
        setFeedback({ tone: "ok", text: t("office.chz.connectionVerified") });
      } else if (parsed.success && orderParsed.success) {
        const connection = { ...parsed.data, ...orderParsed.data };
        await session.call((token) => session.api.checkChzOrderConnection(token, connection));
        setFeedback({ tone: "ok", text: t("office.chz.suzVerified") });
      }
    } catch (error) {
      setFeedback({
        tone: "error",
        text:
          kind === "checkSuz"
            ? orderErrorText(t, error)
            : t("office.chz.errors." + chzErrorCode(error), {
                defaultValue: t("office.chz.errors.generic"),
              }),
      });
    } finally {
      inFlight.current = false;
      setBusy(undefined);
    }
  }

  const header = (
    <PageHeader
      title={t("office.chz.settingsTitle")}
      description={t("office.chz.settingsSummary")}
    />
  );
  if (!access.allowed)
    return (
      <>
        {header}
        {access.notice}
      </>
    );
  return (
    <>
      {header}
      <Card title={t("office.chz.connectionTitle")} titleAs="h2" className="chz-settings">
        <form
          className="standalone-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!parsed.success || busy !== undefined) return;
            if (!emptyOrderSettings && !orderParsed.success) return;
            try {
              // Preserve the saved connection of the other contour even if its unsaved draft is incomplete.
              const saved = readSuzSettings(settingsKey);
              saved[values.environment] = orderParsed.success ? orderParsed.data : undefined;
              saveChzConnection(settingsKey, parsed.data, saved);
              setFeedback({ tone: "ok", text: t("office.common.saved") });
            } catch {
              setFeedback({ tone: "error", text: t("office.chz.storageError") });
            }
          }}
        >
          {feedback && <Alert tone={feedback.tone}>{feedback.text}</Alert>}
          {organization.data?.inn && (
            <p>{t("office.chz.settingsInn", { inn: organization.data.inn })}</p>
          )}
          <Select<ChzEnvironment>
            label={t("office.chz.environment")}
            disabled={busy !== undefined}
            value={values.environment}
            options={[
              { value: "sandbox", label: t("office.chz.sandbox") },
              { value: "production", label: t("office.chz.production") },
            ]}
            onValueChange={(environment) => change({ environment })}
          />
          <Select
            label={t("office.chz.certificate")}
            disabled={busy !== undefined || options.length === 0}
            value={values.thumbprint}
            options={[{ value: "", label: t("office.chz.pickCertificate") }, ...options]}
            onValueChange={(thumbprint) => change({ thumbprint })}
          />
          <div>
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== undefined}
              onClick={() => void run("certificates")}
            >
              {t("office.chz.loadCertificates")}
            </Button>
          </div>
          {certificates?.length === 0 && (
            <Alert tone="warn">{t("office.chz.noCertificates")}</Alert>
          )}
          <Checkbox
            label={t("office.chz.powerOfAttorney")}
            checked={values.usePowerOfAttorney}
            disabled={busy !== undefined}
            onCheckedChange={(usePowerOfAttorney) => change({ usePowerOfAttorney })}
          />
          <div className="standalone-form">
            <h3>{t("office.chz.suzTitle")}</h3>
            <p>{t("office.chz.suzHelp")}</p>
            <Input
              label={t("office.chz.suzId")}
              value={orderSettings.omsId}
              disabled={busy !== undefined}
              onChange={(event) => {
                const omsId = event.target.value;
                setSuz((previous) => ({
                  ...previous,
                  [values.environment]: { ...orderSettings, omsId },
                }));
                setFeedback(undefined);
              }}
            />
            <Input
              label={t("office.chz.suzConnectionId")}
              value={orderSettings.omsConnection}
              disabled={busy !== undefined}
              onChange={(event) => {
                const omsConnection = event.target.value;
                setSuz((previous) => ({
                  ...previous,
                  [values.environment]: { ...orderSettings, omsConnection },
                }));
                setFeedback(undefined);
              }}
            />
            {!emptyOrderSettings && !orderParsed.success && (
              <Alert tone="warn">{t("office.chz.suzInvalid")}</Alert>
            )}
          </div>
          {busy !== undefined && <div role="status">{t("office.chz.progress." + busy)}</div>}
          <RowActions>
            <Button
              type="submit"
              disabled={
                !parsed.success ||
                (!emptyOrderSettings && !orderParsed.success) ||
                busy !== undefined
              }
            >
              {t("office.common.save")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!parsed.success || !organization.data?.inn || busy !== undefined}
              onClick={() => void run("check")}
            >
              {t("office.chz.checkConnection")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={
                !parsed.success ||
                !orderParsed.success ||
                !organization.data?.inn ||
                busy !== undefined
              }
              onClick={() => void run("checkSuz")}
            >
              {t("office.chz.suzCheck")}
            </Button>
          </RowActions>
        </form>
      </Card>
    </>
  );
}
