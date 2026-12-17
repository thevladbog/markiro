import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Checkbox, DefinitionGrid, Input, Modal, Select } from "@markiro/ui";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import {
  type ChzDocument,
  type ChzEnvironment,
  type ChzLevel,
  type ChzOperationResult,
  type ShiftAggregation,
} from "../../host/chz-aggregation.js";
import type { OfficeShift } from "../../host/protocol.js";
import { useOfficeQuery } from "../office-query.js";
import { useChzAccess } from "./access.js";
import { Contour } from "./Contour.js";
import { useOfficeSession } from "../office-session.js";
import { LoadError, PageLoading } from "../page-state.js";
import "./chz.css";
import {
  chzErrorCode,
  processingStatus,
  readChzConnection,
  useChzConnectionKey,
} from "./connection.js";

type Operation = "preview" | "submit" | "refresh" | "release" | "confirmNoDocument";
type Report = NonNullable<ShiftAggregation["report"]>;

function ReportStatus({
  report,
  environment,
  inactive,
}: {
  report: Report;
  environment: ChzEnvironment;
  inactive?: boolean;
}) {
  const { t } = useTranslation();
  let status: string = report.state;
  if (report.canRelease === true) status = "reserved";
  else if (report.released === true) status = "released";
  else if (report.state === "submitted") status = processingStatus(report.status);
  const tone = status === "processed" ? "ok" : status === "submitted" ? "info" : "warn";
  return (
    <Alert tone={tone}>
      <div className="chz-contour-row">
        {inactive && <Contour environment={environment} />}
        {t("office.chz.status." + status)}
      </div>
      {report.documentId !== null && (
        <div>{t("office.chz.document", { id: report.documentId })}</div>
      )}
      {report.state === "submitted" && (
        <div>{t("office.chz.aggregateCount", { count: report.aggregateCount })}</div>
      )}
    </Alert>
  );
}

export function ChzAggregationDialog({
  shift,
  onClose,
}: {
  shift: OfficeShift;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const session = useOfficeSession();
  const access = useChzAccess();
  const queryClient = useQueryClient();
  const settingsKey = useChzConnectionKey();
  const [connection] = useState(() => readChzConnection(settingsKey));
  const environment = connection?.environment ?? "sandbox";
  const otherEnvironment = environment === "sandbox" ? "production" : "sandbox";
  const [level, setLevel] = useState<ChzLevel>("boxes");
  const [prepared, setPrepared] = useState<{ document: ChzDocument; productGroup: string }>();
  const [documentId, setDocumentId] = useState("");
  const [journalCheckedFor, setJournalCheckedFor] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [result, setResult] = useState<ChzOperationResult>();
  const [operation, setOperation] = useState<Operation>();
  const inFlight = useRef(false);

  const status = useOfficeQuery(
    ["office", "chz-aggregation", shift.id, environment, level],
    (api, token) => api.getShiftAggregation(token, shift.id, environment, level),
  );
  const otherStatus = useOfficeQuery(
    ["office", "chz-aggregation", shift.id, otherEnvironment, level],
    (api, token) => api.getShiftAggregation(token, shift.id, otherEnvironment, level),
  );
  const view = status.data;
  const report = view?.report;
  const otherReport = otherStatus.data?.report;
  const busy = operation !== undefined;
  const noActiveReport = report == null || report.state === "rejected";
  const restoreCheck = view?.restoreCheckRequired === true;
  const unlinkedAttempt = report?.state === "sending" || report?.state === "unknown";
  const canConfirmAbsence = restoreCheck && (noActiveReport || unlinkedAttempt);
  const restoreTarget = [shift.id, environment, level, report?.attemptId].join(":");
  const journalChecked = journalCheckedFor === restoreTarget;
  const canSend = noActiveReport && !restoreCheck;
  const canRelease = !restoreCheck && report?.canRelease === true;
  const localOnly = !access.allowed && !access.pending;
  const canReleaseOther =
    localOnly && !otherStatus.data?.restoreCheckRequired && otherReport?.canRelease === true;
  const canRecover = canConfirmAbsence || (!canRelease && unlinkedAttempt);
  const canRefresh = report?.state === "submitted";
  const ready = view !== undefined && !status.isError && !status.isFetching;
  const unsupportedGroup = /^(tobacco|otp|ncp)$/u.test(view?.productGroup ?? "");
  const eligible =
    ready && canSend && !unsupportedGroup && Boolean(view.participantInn && view.productGroup);
  const canContinue = access.allowed && ready && connection !== null && !busy;
  const levelLabel = t("office.chz." + level);

  async function run(next: Operation, releaseEnvironment = environment) {
    if (inFlight.current || (next !== "release" && !canContinue)) return;
    inFlight.current = true;
    setOperation(next);
    setFailure(undefined);
    if (next !== "release") setResult(undefined);
    try {
      if (next === "preview") {
        const { document, productGroup } = await session.call((token) =>
          session.api.getChzAggregationPreview(token, shift.id, environment, level),
        );
        setPrepared({ document, productGroup });
      } else if (next === "release") {
        const reservation = releaseEnvironment === environment ? report : otherReport;
        if (!reservation?.canRelease) return;
        await session.call((token) =>
          session.api.releaseChzAggregation(
            token,
            shift.id,
            releaseEnvironment,
            level,
            reservation.attemptId,
          ),
        );
      } else if (next === "confirmNoDocument" && canConfirmAbsence && journalChecked) {
        setJournalCheckedFor(undefined);
        const attemptId = unlinkedAttempt ? report.attemptId : undefined;
        await session.call((token) =>
          session.api.confirmNoRestoredChzAggregation(
            token,
            shift.id,
            environment,
            level,
            attemptId,
          ),
        );
      } else if (
        connection !== null &&
        (next === "refresh" || (next === "submit" && prepared !== undefined))
      ) {
        const response = await session.call((officeToken) => {
          const target = { ...connection, officeToken, shiftId: shift.id, level };
          if (next === "refresh") {
            return session.api.refreshChzAggregation(target, canRecover ? documentId.trim() : null);
          }
          if (prepared === undefined) throw new Error("invalid_report");
          return session.api.submitChzAggregation(target, prepared.document, prepared.productGroup);
        });
        setResult(response);
        if (response.unrecordedDocumentId !== null) setDocumentId(response.unrecordedDocumentId);
      }
    } catch (error) {
      setFailure(chzErrorCode(error));
    } finally {
      if (next !== "preview") {
        await (releaseEnvironment === environment ? status : otherStatus).refetch();
        await queryClient.invalidateQueries({ queryKey: ["office", "chz-documents"] });
      }
      if (next === "submit") setPrepared(undefined);
      inFlight.current = false;
      setOperation(undefined);
    }
  }

  useEffect(() => {
    if (prepared !== undefined) document.getElementById(id + "-back")?.focus();
  }, [id, prepared]);

  function close() {
    if (inFlight.current) return;
    if (prepared !== undefined) setPrepared(undefined);
    else onClose();
  }

  return (
    <Modal
      open
      title={
        prepared === undefined
          ? t("office.chz.title", { number: shift.number })
          : t("office.chz.confirmTitle")
      }
      onClose={close}
      closeLabel={t("office.common.close")}
      footer={
        <>
          <Button id={id + "-back"} variant="secondary" disabled={busy} onClick={close}>
            {t(prepared === undefined ? "office.common.close" : "office.chz.back")}
          </Button>
          {prepared !== undefined ? (
            <Button disabled={!canContinue || !eligible} onClick={() => void run("submit")}>
              {t("office.chz.submit")}
            </Button>
          ) : canRelease ? (
            <Button disabled={!ready || busy} onClick={() => void run("release")}>
              {t("office.chz.release")}
            </Button>
          ) : localOnly ? null : canSend ? (
            <Button disabled={!canContinue || !eligible} onClick={() => void run("preview")}>
              {t("office.chz.review")}
            </Button>
          ) : (
            <>
              {canConfirmAbsence && (
                <Button
                  variant="secondary"
                  disabled={!canContinue || !journalChecked || documentId.trim() !== ""}
                  onClick={() => void run("confirmNoDocument")}
                >
                  {t("office.chz.confirmNoDocument")}
                </Button>
              )}
              <Button
                disabled={
                  !canContinue ||
                  (!canRefresh && !canRecover) ||
                  (canRecover && !/^[a-zA-Z0-9_-]{1,150}$/.test(documentId.trim()))
                }
                onClick={() => void run("refresh")}
              >
                {t(canRecover ? "office.chz.recover" : "office.chz.refresh")}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="office-stack">
        {access.notice && <div inert={busy}>{access.notice}</div>}
        {prepared !== undefined ? (
          <>
            {environment === "production" && (
              <Alert tone="warn">{t("office.chz.productionNotice")}</Alert>
            )}
            <DefinitionGrid
              className="chz-confirmation"
              items={[
                {
                  id: "confirmShift",
                  term: t("office.chz.confirmShift"),
                  description: shift.number,
                },
                { id: "level", term: t("office.chz.level"), description: levelLabel },
                {
                  id: "environment",
                  term: t("office.chz.environment"),
                  description: <Contour environment={environment} compact />,
                },
                {
                  id: "confirmInn",
                  term: t("office.chz.confirmInn"),
                  description: prepared.document.participantId,
                },
                {
                  id: "confirmAggregates",
                  term: t("office.chz.confirmAggregates"),
                  description: prepared.document.aggregationUnits.length,
                },
                {
                  id: "members",
                  term: t(
                    level === "boxes" ? "office.chz.confirmCodes" : "office.chz.confirmBoxes",
                  ),
                  description: prepared.document.aggregationUnits.reduce(
                    (total, unit) => total + unit.sntins.length,
                    0,
                  ),
                },
              ]}
            />
          </>
        ) : (
          <>
            <Select<ChzLevel>
              label={t("office.chz.level")}
              disabled={busy || !shift.palletsEnabled}
              value={level}
              options={[
                { value: "boxes", label: t("office.chz.boxes") },
                ...(shift.palletsEnabled
                  ? [{ value: "pallets" as const, label: t("office.chz.pallets") }]
                  : []),
              ]}
              onValueChange={(value) => {
                setLevel(value);
                setDocumentId("");
                setJournalCheckedFor(undefined);
                setFailure(undefined);
                setResult(undefined);
              }}
            />
            {connection === null && access.allowed ? (
              <Alert tone="info">
                {t("office.chz.connectionNeeded")}{" "}
                <Link to="/chz" onClick={onClose}>
                  {t("office.chz.openSettings")}
                </Link>
              </Alert>
            ) : (
              <div className="chz-contour-row">
                {t("office.chzDocuments.form.target")}
                <Contour environment={environment} compact />
              </div>
            )}
            {status.isPending && <PageLoading />}
            {status.isError && (
              <LoadError error={status.error} onRetry={() => void status.refetch()} />
            )}
            {localOnly && otherStatus.isError && (
              <LoadError error={otherStatus.error} onRetry={() => void otherStatus.refetch()} />
            )}
            {localOnly && ready && otherStatus.isSuccess && !report && !otherReport && (
              <Alert tone="info">{t("office.chz.noReservation")}</Alert>
            )}
            {access.allowed && ready && canSend && (!view.participantInn || !view.productGroup) && (
              <Alert tone="warn">{t("office.chz.missingProfile")}</Alert>
            )}
            {ready && unsupportedGroup && (
              <Alert tone="warn">{t("office.chz.errors.unsupported_chz_group")}</Alert>
            )}
            {restoreCheck && (
              <Alert tone="warn">
                {t(canRefresh ? "office.chz.restoreLinked" : "office.chz.restoreCheck")}
              </Alert>
            )}
            {canRelease && <Alert tone="warn">{t("office.chz.releaseNotice")}</Alert>}
            {report != null && (
              <>
                <ReportStatus report={report} environment={environment} />
                <Link to={`/chz-documents/aggregation/${report.attemptId}`} onClick={onClose}>
                  {t("office.chz.showDocument")}
                </Link>
              </>
            )}
            {access.allowed && canRecover && (
              <Input
                id={id + "-document"}
                label={t("office.chz.findDocument")}
                value={documentId}
                maxLength={150}
                disabled={busy}
                onChange={(event) => setDocumentId(event.target.value)}
              />
            )}
            {access.allowed &&
              canConfirmAbsence &&
              connection !== null &&
              documentId.trim() === "" && (
                <Checkbox
                  label={t("office.chz.restoreJournalChecked")}
                  checked={journalChecked}
                  disabled={!canContinue}
                  onCheckedChange={(checked) =>
                    setJournalCheckedFor(checked ? restoreTarget : undefined)
                  }
                />
              )}
            {otherReport != null && (
              <ReportStatus report={otherReport} environment={otherEnvironment} inactive />
            )}
            {canReleaseOther && (
              <Button
                variant="secondary"
                disabled={busy || otherStatus.isFetching || otherStatus.isError}
                onClick={() => void run("release", otherEnvironment)}
              >
                {t("office.chz.release")} · {t("office.chz." + otherEnvironment)}
              </Button>
            )}
          </>
        )}
        {operation !== undefined && (
          <div role="status">{t("office.chz.progress." + operation)}</div>
        )}
        {failure !== undefined && (
          <Alert tone="error">
            {t("office.chz.errors." + failure, {
              defaultValue: t("office.chz.errors.generic"),
            })}
          </Alert>
        )}
        {result?.unrecordedDocumentId != null && (
          <Alert tone="warn">
            {t("office.chz.unrecorded", { id: result.unrecordedDocumentId })}
          </Alert>
        )}
        {result?.httpStatus != null && (
          <Alert tone="error">{t("office.chz.httpStatus", { status: result.httpStatus })}</Alert>
        )}
        {(result?.errors.length ?? 0) > 0 && (
          <Alert tone="error">
            <ul>
              {result?.errors.slice(0, 10).map((error, index) => (
                <li key={index}>{error}</li>
              ))}
            </ul>
          </Alert>
        )}
      </div>
    </Modal>
  );
}
