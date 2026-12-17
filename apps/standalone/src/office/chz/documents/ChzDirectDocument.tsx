import {
  Alert,
  Button,
  Card,
  Checkbox,
  DefinitionGrid,
  Input,
  PageHeader,
  Select,
} from "@markiro/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router";

import {
  confirmChzDocumentAbsent,
  refreshChzDocument,
  sendChzDocument,
  type ChzDirectKind,
  type ChzSource,
  type ChzSubmissionParameters,
} from "../../../host/chz-direct.js";
import { isCivilDate } from "../../../lib/civil-date.js";
import { FormDialog } from "../../FormDialog.js";
import { useOfficeQuery } from "../../office-query.js";
import { useOfficeSession } from "../../office-session.js";
import { LoadError, PageLoading } from "../../page-state.js";
import { shiftCardPath } from "../../shifts/shift-card.js";
import {
  chzErrorCode,
  orderErrorText,
  readChzConnection,
  readChzOrderConnection,
  useChzConnectionKey,
} from "../connection.js";
import { Contour, DOCUMENTS_PATH, DOCUMENTS_QUERY, RegistryBack, formatUpdated } from "./shared.js";
import { useChzAccess } from "../access.js";

const CERTIFICATES = [
  "CONFORMITY_DECLARATION",
  "CONFORMITY_CERTIFICATE",
  "STATE_REGISTRATION_CERTIFICATE",
] as const;
const PRODUCTION = ["application", "introduction"] as const;

export function ChzProductionButton({ shiftId }: { shiftId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {t("office.chzDirect.production")}
      </Button>
      {open && (
        <ChzDirectDialog sourceKind="shift" sourceId={shiftId} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

export function ChzDirectDialog({
  sourceKind,
  sourceId,
  operation,
  expectedMembers,
  expectedLocalMembers,
  count,
  onClose,
}: {
  sourceKind: ChzSource;
  sourceId: string;
  operation?: ChzDirectKind;
  expectedMembers?: string[];
  expectedLocalMembers?: string[];
  count?: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const session = useOfficeSession();
  const navigate = useNavigate();
  const settingsKey = useChzConnectionKey();
  const [connection] = useState(() => readChzConnection(settingsKey));
  const suz =
    connection === null ? null : readChzOrderConnection(settingsKey, connection.environment);
  const preview = useOfficeQuery(
    ["office", "chz-direct-preview", sourceKind, sourceId],
    (api, token) => api.getChzDirectPreview(token, sourceKind, sourceId),
    { enabled: connection !== null },
  );
  const [kind, setKind] = useState<ChzDirectKind>(operation ?? "application");
  const [expirationDate, setExpirationDate] = useState("");
  const [alcoholVolume, setAlcoholVolume] = useState("");
  const [tnved, setTnved] = useState("");
  const [certificateKind, setCertificateKind] = useState("");
  const [certificateNumber, setCertificateNumber] = useState("");
  const [certificateDate, setCertificateDate] = useState("");
  const [error, setError] = useState<string>();
  const [restoreReviewing, setRestoreReviewing] = useState(false);
  const [restoreChecked, setRestoreChecked] = useState(false);
  const restoreRequired =
    connection !== null &&
    preview.data?.restoreRequiredFor?.includes(connection.environment) === true;
  const application = kind === "application";
  const introduction = kind === "introduction";
  const alcohol = alcoholVolume.trim().replace(",", ".");
  const ready =
    connection !== null &&
    preview.data !== undefined &&
    !preview.isFetching &&
    !preview.isError &&
    !restoreRequired &&
    (!application ||
      (suz !== null &&
        isCivilDate(expirationDate) &&
        expirationDate >= preview.data.productionDate &&
        /^\d{1,2}(?:\.\d)?$/u.test(alcohol))) &&
    (!introduction ||
      (/^\d{10}$/u.test(tnved) &&
        (certificateKind === "" ||
          (certificateNumber.trim().length > 0 && isCivilDate(certificateDate)))));

  async function reviewRestore() {
    if (!restoreChecked || connection === null || preview.data === undefined) return;
    const { digest } = preview.data;
    const { environment } = connection;
    setError(undefined);
    setRestoreReviewing(true);
    try {
      await session.call((token) =>
        session.api.reviewChzDirectRestore(token, sourceKind, sourceId, environment, digest),
      );
      setRestoreChecked(false);
      await preview.refetch();
    } catch (failure) {
      setError(orderErrorText(t, failure));
    } finally {
      setRestoreReviewing(false);
    }
  }

  async function submit() {
    if (!ready || connection === null || preview.data === undefined) return;
    const parameters: ChzSubmissionParameters = {
      ...(application ? { expirationDate, alcoholVolume: alcohol } : {}),
      ...(introduction ? { tnved } : {}),
      ...(introduction && certificateKind !== ""
        ? {
            certificate: {
              kind: certificateKind,
              number: certificateNumber,
              date: certificateDate,
            },
          }
        : {}),
      ...(expectedMembers === undefined ? {} : { expectedMembers }),
      ...(expectedLocalMembers === undefined ? {} : { expectedLocalMembers }),
    };
    setError(undefined);
    const digest = preview.data.digest;
    try {
      const row = await session.call((officeToken) =>
        sendChzDocument(officeToken, {
          ...connection,
          suz,
          sourceKind,
          sourceId,
          kind,
          digest,
          parameters,
        }),
      );
      void client.invalidateQueries({ queryKey: DOCUMENTS_QUERY });
      onClose();
      void navigate(`${DOCUMENTS_PATH}/direct/${row.id}`);
    } catch (failure) {
      setError(orderErrorText(t, failure));
    }
  }

  return (
    <FormDialog
      title={t(
        operation === undefined
          ? "office.chzDirect.production"
          : `office.chzDirect.operation.${operation}`,
      )}
      submitLabel={t("office.chzDirect.signAndSend")}
      submitDisabled={!ready}
      onClose={onClose}
      onSubmit={submit}
      alert={error === undefined ? undefined : <Alert tone="error">{error}</Alert>}
    >
      {connection === null ? (
        <Alert tone="warn">
          <Link to="/chz">{t("office.chzCatalog.configure")}</Link>
        </Alert>
      ) : (
        <>
          <div>
            <Contour environment={connection.environment} />
          </div>
          {sourceKind === "shift" && (
            <Select
              label={t("office.chzSync.documentType")}
              options={PRODUCTION.map((value) => ({
                value,
                label: t(`office.chzDirect.operation.${value}`),
              }))}
              value={kind}
              onValueChange={(value) => {
                if (value === "application" || value === "introduction") setKind(value);
              }}
            />
          )}
          {preview.isPending && <PageLoading />}
          {preview.isError &&
            (chzErrorCode(preview.error) === "chz_production_group" ||
            chzErrorCode(preview.error) === "unsupported_chz_group" ? (
              <Alert tone="warn">{orderErrorText(t, preview.error)}</Alert>
            ) : (
              <LoadError error={preview.error} onRetry={() => void preview.refetch()} />
            ))}
          {preview.data !== undefined && (
            <p>
              {t(
                sourceKind === "shift"
                  ? "office.chzDirect.reviewProduction"
                  : "office.chzDirect.reviewPack",
                {
                  count: count ?? preview.data.count,
                  date: preview.data.productionDate,
                  sscc: preview.data.sscc,
                },
              )}
            </p>
          )}
          {restoreRequired && (
            <>
              <Alert tone="warn">{t("office.chzDirect.restoreHelp")}</Alert>
              <Checkbox
                label={t("office.chzDirect.restoreChecked")}
                checked={restoreChecked}
                disabled={restoreReviewing}
                onCheckedChange={setRestoreChecked}
              />
              <Button
                type="button"
                variant="secondary"
                loading={restoreReviewing}
                disabled={!restoreChecked}
                onClick={() => void reviewRestore()}
              >
                {t("office.chzDirect.restoreConfirm")}
              </Button>
            </>
          )}
          {application && (
            <>
              {suz === null && <Alert tone="warn">{t("office.chzDirect.configureSuz")}</Alert>}
              <Input
                type="date"
                label={t("office.chzDirect.expiration")}
                value={expirationDate}
                onChange={(event) => setExpirationDate(event.target.value)}
              />
              <Input
                inputMode="decimal"
                label={t("office.chzDirect.alcohol")}
                value={alcoholVolume}
                onChange={(event) => setAlcoholVolume(event.target.value)}
              />
            </>
          )}
          {introduction && (
            <>
              <Input
                inputMode="numeric"
                label={t("office.chzDirect.tnved")}
                maxLength={10}
                value={tnved}
                onChange={(event) => setTnved(event.target.value)}
              />
              <Select
                label={t("office.chzDirect.certificate")}
                value={certificateKind}
                onValueChange={setCertificateKind}
                options={[
                  { value: "", label: t("office.chzDirect.noCertificate") },
                  ...CERTIFICATES.map((value) => ({
                    value,
                    label: t(`office.chzDirect.certificateKind.${value}`),
                  })),
                ]}
              />
              {certificateKind !== "" && (
                <>
                  <Input
                    label={t("office.chzDirect.certificateNumber")}
                    maxLength={255}
                    value={certificateNumber}
                    onChange={(event) => setCertificateNumber(event.target.value)}
                  />
                  <Input
                    type="date"
                    label={t("office.chzDirect.certificateDate")}
                    value={certificateDate}
                    onChange={(event) => setCertificateDate(event.target.value)}
                  />
                </>
              )}
            </>
          )}
        </>
      )}
    </FormDialog>
  );
}

export function ChzDirectDocumentPage() {
  const { t } = useTranslation();
  const { id = "" } = useParams();
  const session = useOfficeSession();
  const client = useQueryClient();
  const settingsKey = useChzConnectionKey();
  const access = useChzAccess();
  const connection = access.allowed ? readChzConnection(settingsKey) : null;
  const [refreshing, setRefreshing] = useState(false);
  const [confirmAbsent, setConfirmAbsent] = useState(false);
  const [senderStopped, setSenderStopped] = useState(false);
  const [recoveryNumber, setRecoveryNumber] = useState("");
  const [error, setError] = useState<string>();
  const queryKey = [...DOCUMENTS_QUERY, "direct", id];
  const query = useOfficeQuery(queryKey, (api, token) => api.getChzDirectDocument(token, id));
  if (query.isPending) return <PageLoading />;
  if (query.isError) {
    return (
      <>
        <RegistryBack />
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      </>
    );
  }
  const doc = query.data;
  const uncertain = doc.status === "sending" || doc.status === "unknown";
  const mayRecover = doc.externalId === null && (uncertain || doc.status === "cancelled");
  const sending = doc.status === "sending";
  const mayRelease =
    doc.externalId === null && (doc.status === "reserved" || doc.status === "unknown" || sending);
  const type = doc.documentKind;
  const label = t(`office.chzDirect.type.${type}`, { defaultValue: type });
  async function release() {
    setError(undefined);
    try {
      const updated = await session.call((officeToken) =>
        confirmChzDocumentAbsent(officeToken, id, sending && senderStopped),
      );
      client.setQueryData(queryKey, updated);
      void client.invalidateQueries({ queryKey: DOCUMENTS_QUERY });
      setConfirmAbsent(false);
    } catch (failure) {
      setError(orderErrorText(t, failure));
    }
  }

  async function refresh(number?: string) {
    if (connection === null) return;
    setRefreshing(true);
    setError(undefined);
    try {
      const suz = readChzOrderConnection(settingsKey, doc.environment);
      const updated = await session.call((officeToken) =>
        refreshChzDocument(officeToken, id, connection, suz, number),
      );
      client.setQueryData(queryKey, updated);
      void client.invalidateQueries({ queryKey: DOCUMENTS_QUERY });
    } catch (failure) {
      setError(orderErrorText(t, failure));
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="chz-documents">
      <RegistryBack />
      <PageHeader
        title={label}
        actions={
          doc.externalId === null && !uncertain && doc.status !== "reserved" ? undefined : (
            <Button
              variant="secondary"
              loading={refreshing}
              disabled={connection === null}
              onClick={() => void refresh()}
            >
              {t("office.chzDirect.refresh")}
            </Button>
          )
        }
      />
      <div className="chz-documents__meta">
        <Contour environment={doc.environment} />
      </div>
      {access.notice}
      {(uncertain || error !== undefined) && (
        <Alert tone={uncertain ? "warn" : "error"}>
          {error ?? t("office.chzDirect.uncertain")}
        </Alert>
      )}
      {doc.status === "PARTIALLY" && (
        <Alert tone="warn" role="status">
          {t("office.chzDirect.partialHelp")}
        </Alert>
      )}
      {doc.status === "FAILED" && doc.errors.length === 0 && (
        <Alert tone="error" role="status">
          {t("office.chzDirect.failedHelp")}
        </Alert>
      )}
      {mayRecover && (
        <Card>
          <p>{t("office.chzDirect.recoverHelp")}</p>
          <Input
            label={t("office.chzDirect.recoverNumber")}
            value={recoveryNumber}
            onChange={(event) => setRecoveryNumber(event.target.value)}
          />
          <Button
            variant="secondary"
            disabled={connection === null || recoveryNumber.trim() === "" || refreshing}
            onClick={() => void refresh(recoveryNumber.trim())}
          >
            {t("office.chzDirect.recover")}
          </Button>
        </Card>
      )}
      {mayRelease && (
        <div>
          <Button
            variant="secondary"
            onClick={() => {
              setSenderStopped(false);
              setConfirmAbsent(true);
            }}
          >
            {t(sending ? "office.chzDirect.recoverOtherOffice" : "office.chzDirect.confirmAbsent")}
          </Button>
        </div>
      )}
      {confirmAbsent && (
        <FormDialog
          title={t(
            sending ? "office.chzDirect.recoverOtherOffice" : "office.chzDirect.confirmAbsent",
          )}
          submitLabel={t("office.chzDirect.markAbsent")}
          submitDisabled={sending && !senderStopped}
          onSubmit={release}
          onClose={() => setConfirmAbsent(false)}
          alert={error === undefined ? undefined : <Alert tone="error">{error}</Alert>}
        >
          {sending ? (
            <>
              {doc.senderDeviceName !== undefined && (
                <p>{t("office.chzDirect.senderDevice", { name: doc.senderDeviceName })}</p>
              )}
              <p>{t("office.chzDirect.senderStoppedHelp")}</p>
              <Checkbox
                label={t("office.chzDirect.senderStoppedConfirmed")}
                checked={senderStopped}
                onCheckedChange={setSenderStopped}
              />
            </>
          ) : (
            <p>{t("office.chzDirect.confirmAbsentHelp")}</p>
          )}
        </FormDialog>
      )}
      <Card>
        <DefinitionGrid
          items={[
            {
              id: "number",
              term: t("office.chzSync.number"),
              description: doc.externalId ?? t("office.common.none"),
            },
            {
              id: "status",
              term: t("office.chzSync.status"),
              description: t(`office.chzDirect.status.${doc.status}`, { defaultValue: doc.status }),
            },
            { id: "count", term: t("office.chzDirect.count"), description: doc.count },
            {
              id: "date",
              term: t("office.chzSync.docDate"),
              description: formatUpdated(doc.createdAt),
            },
            {
              id: "shift",
              term: t("office.chzDocuments.columns.source"),
              description: (
                <Link to={shiftCardPath(doc.shiftId)}>{t("office.chzDocuments.openShift")}</Link>
              ),
            },
          ]}
        />
      </Card>
      {doc.errors.map((message, index) => (
        <Alert key={index} tone="error">
          {t(`office.chzDocuments.error.${message}`, { defaultValue: message })}
        </Alert>
      ))}
    </div>
  );
}
