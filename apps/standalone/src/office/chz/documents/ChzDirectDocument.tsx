import { Alert, Button, Card, Checkbox, DefinitionGrid, Input, PageHeader } from "@markiro/ui";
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
import {
  ProductionFields,
  productionDraft,
  productionParameters,
  type Draft,
} from "./ProductionFields.js";
import { FormDialog } from "../../FormDialog.js";
import { useOfficeQuery } from "../../office-query.js";
import { useOfficeSession } from "../../office-session.js";
import { LoadError, PageLoading } from "../../page-state.js";
import { civilDateLabel } from "../../shifts/shift-list.js";
import { ChzProductionSteps, productionSteps, type Operation } from "./ChzProductionSteps.js";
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
  const access = useChzAccess();
  const [connection] = useState(() => readChzConnection(settingsKey));
  const suz =
    connection === null ? null : readChzOrderConnection(settingsKey, connection.environment);
  const preview = useOfficeQuery(
    ["office", "chz-direct-preview", sourceKind, sourceId],
    (api, token) => api.getChzDirectPreview(token, sourceKind, sourceId),
    { enabled: connection !== null },
  );
  const [choice, choose] = useState<Operation>();
  const [sending, setSending] = useState(false);
  const steps =
    sourceKind === "shift" && preview.data && connection
      ? productionSteps(preview.data, connection.environment, choice)
      : undefined;
  const kind = sourceKind === "shift" ? steps?.selected : operation;
  const report = steps?.reportDone ? steps.report : undefined;
  const reportedDate = report?.productionDate;
  const reconcileDate =
    kind === "introduction" && preview.data?.restoredShift === true && !reportedDate;
  // A background refresh must never attach an existing draft to a new report.
  const reviewKey = [preview.data?.digest, report?.id, reconcileDate].join(":");
  const [edits, setEdits] = useState<{ key: string; draft: Draft }>();
  const draft =
    edits?.key === reviewKey
      ? edits.draft
      : productionDraft(preview.data, reconcileDate ? "" : reportedDate);
  const [confirmation, setConfirmation] = useState<string>();
  const dateKey = reviewKey + ":" + draft.productionDate;
  const dateConfirmed = draft.productionDate !== "" && confirmation === dateKey;
  function setDraft(next: Draft) {
    if (next.productionDate !== draft.productionDate) setConfirmation(undefined);
    setEdits({ key: reviewKey, draft: next });
  }
  const [error, setError] = useState<string>();
  const [restoreReviewing, setRestoreReviewing] = useState(false);
  const [restoreChecked, setRestoreChecked] = useState(false);
  const restoreRequired =
    connection !== null &&
    preview.data?.restoreRequiredFor?.includes(connection.environment) === true;
  const application = kind === "application";
  const fields =
    sourceKind === "shift" && preview.data
      ? productionParameters(preview.data, application, draft)
      : {};
  const ready =
    access.allowed &&
    connection !== null &&
    preview.data !== undefined &&
    !preview.isFetching &&
    !preview.isError &&
    !restoreRequired &&
    kind !== undefined &&
    fields !== null &&
    (!reconcileDate || dateConfirmed) &&
    (!application || suz !== null);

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
    if (!ready || kind === undefined || connection === null || preview.data === undefined) return;
    const parameters: ChzSubmissionParameters = {
      ...fields,
      ...(kind === "introduction" && report ? { reviewedApplicationId: report.id } : {}),
      ...(reconcileDate ? { confirmedRestoredDate: draft.productionDate } : {}),
      ...(expectedMembers === undefined ? {} : { expectedMembers }),
      ...(expectedLocalMembers === undefined ? {} : { expectedLocalMembers }),
    };
    setError(undefined);
    setSending(true);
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
      void client.invalidateQueries({ queryKey: ["office", "chz-direct-preview"] });
      onClose();
      void navigate(`${DOCUMENTS_PATH}/direct/${row.id}`);
    } catch (failure) {
      setError(orderErrorText(t, failure));
    } finally {
      setSending(false);
    }
  }

  return (
    <FormDialog
      title={t(
        sourceKind === "shift"
          ? "office.chzDirect.operation.introduction"
          : `office.chzDirect.operation.${kind}`,
      )}
      {...(sourceKind === "shift" ? { width: 680 } : {})}
      submitLabel={t(
        sourceKind !== "shift" || !kind
          ? "office.chzDirect.signAndSend"
          : application
            ? "office.chzDirect.signReport"
            : "office.chzDirect.signIntro",
      )}
      submitDisabled={!ready}
      onClose={onClose}
      onSubmit={submit}
      alert={error === undefined ? undefined : <Alert tone="error">{error}</Alert>}
    >
      {access.notice}
      {connection === null ? (
        <Alert tone="warn">
          <Link to="/chz">{t("office.chzCatalog.configure")}</Link>
        </Alert>
      ) : (
        <>
          <div className="chz-documents__meta">
            <Contour environment={connection.environment} />
            {steps && <strong>{preview.data?.groupName ?? preview.data?.group}</strong>}
          </div>
          {preview.isPending && <PageLoading />}
          {preview.isError &&
            (sourceKind === "shift" && chzErrorCode(preview.error) === "validation_failed" ? (
              <Alert tone="warn">{t("office.chzDirect.invalidShift")}</Alert>
            ) : chzErrorCode(preview.error) === "chz_production_group" ||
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
                  date: civilDateLabel(preview.data.productionDate),
                  sscc: preview.data.sscc,
                },
              )}
            </p>
          )}
          {steps && preview.data && !preview.isError && (
            <div inert={sending}>
              <ChzProductionSteps
                data={preview.data}
                steps={steps}
                onSelect={(next) => {
                  choose(next);
                  setError(undefined);
                }}
              />
            </div>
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
          {application && suz === null && (
            <Alert tone="warn">
              <Link to="/chz">{t("office.chzDirect.configureSuz")}</Link>
            </Alert>
          )}
          {steps?.selected && preview.data && !preview.isError && (
            <div inert={sending}>
              {reconcileDate && <Alert tone="warn">{t("office.chzDirect.restoreDate")}</Alert>}
              <ProductionFields
                draft={draft}
                reportedDate={reportedDate}
                onChange={setDraft}
                application={application}
                data={preview.data}
              />
              {reconcileDate && (
                <Checkbox
                  label={t("office.chzDirect.confirmDate")}
                  checked={dateConfirmed}
                  disabled={!draft.productionDate}
                  onCheckedChange={(checked) => setConfirmation(checked ? dateKey : undefined)}
                />
              )}
            </div>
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
      void client.invalidateQueries({ queryKey: ["office", "chz-direct-preview"] });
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
      void client.invalidateQueries({ queryKey: ["office", "chz-direct-preview"] });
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
      {type === "UTILISATION" && doc.productGroup === "beer" && (
        <p>{t("office.chzDirect.automatic")}</p>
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
            ...(doc.productionDate
              ? [
                  {
                    id: "production",
                    term: t("office.chzDirect.productionDate"),
                    description: civilDateLabel(doc.productionDate),
                  },
                ]
              : []),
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
