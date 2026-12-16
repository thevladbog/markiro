import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, useId, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { Alert, Button, PageHeader } from "@markiro/ui";

import type { OfficeLine } from "../host/protocol.js";
import { useStoreRecord } from "./records.js";
import { LineDialog } from "./lines/LineDialog.js";
import { ShiftCreateDrawer } from "./shifts/ShiftEditor.js";
import { BlockError } from "./overview/blocks.js";
import { useCan } from "./access.js";
import { formatWhen } from "./backups/backup-format.js";
import { backupWarnings } from "./backups/backup-warnings.js";
import { useBackupTime } from "./backups/backup-time.js";
import { BackupWarnings } from "./backups/BackupWarnings.js";
import { DemoDataNotice } from "./demo/DemoDataNotice.js";
import { withoutDemo } from "./demo/demo.js";
import { HostAddressNotice } from "./overview/HostAddressNotice.js";
import { LicenseNotices, useLicenseNotices } from "./info/license/LicenseNotices.js";
import { AttentionPanel } from "./overview/AttentionPanel.js";
import {
  attentionItems,
  dayFigures,
  firstSteps,
  lineCards,
  recentDays,
  shiftDayRow,
} from "./overview/dashboard-model.js";
import { FirstSteps } from "./overview/FirstSteps.js";
import { KpiStrip } from "./overview/KpiStrip.js";
import { LineCards } from "./overview/LineCards.js";
import {
  reasonMissingShifts,
  silentParticipants,
  waitingOnAbsentDevices,
} from "./overview/overview-model.js";
import { OutputChart } from "./overview/OutputChart.js";
import { OfficeIcon } from "./OfficeIcon.js";
import { civilHeading, zoneClock } from "./overview/overview-time.js";
import { ShiftsPanel } from "./overview/ShiftsPanel.js";
import { SystemPanel } from "./overview/SystemPanel.js";
import {
  blockState,
  hostNowMs,
  inOverviewPeriod,
  useOverviewData,
} from "./overview/use-overview-data.js";
import { officeKeys, useOfficeQuery } from "./office-query.js";
import { revokedDeviceIds } from "./shifts/participation.js";
import "./overview/overview.css";

const NO_SHIFTS: never[] = [];

/** «Обзор» keeps the independent checks usable even if the shift list cannot be read. */
export function OfficeOverview() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canPlan = useCan("planShifts");
  const data = useOverviewData();
  const canEdit = useCan("editReference");
  const [dialog, setDialog] = useState<"line" | "shift" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeId = useId();
  // Creating a line can remove the button which opened its dialog.
  useEffect(() => {
    if (notice !== null) document.getElementById(noticeId)?.focus();
  }, [notice, noticeId]);
  const storeLine = useStoreRecord<OfficeLine>(officeKeys.lines);
  const queryClient = useQueryClient();
  const refreshShifts = () => {
    // Invalidation alone can reuse a first read that started before the save.
    const lists = { queryKey: officeKeys.shifts };
    void queryClient.cancelQueries(lists).then(() => queryClient.invalidateQueries(lists));
  };
  const plan = () => {
    setNotice(null);
    setDialog("shift");
  };
  const settings = useOfficeQuery(officeKeys.exportSettings, (api, token) =>
    api.getExportSettings(token),
  );
  const demo = useOfficeQuery(officeKeys.demoData, (api, token) => api.getDemoData(token));
  const { admin, zone, today, nowMs } = data;

  const answer = data.shifts.data ?? NO_SHIFTS;
  // The host adds every shift closed without its reason whatever its date (spec §12.9): only the
  // attention row reads those; every other block reads the overview's own days.
  const allShifts = useMemo(
    () => answer.filter((shift) => inOverviewPeriod(shift, today)),
    [answer, today],
  );
  // A catalog failure must not hide a shift that the office needs to close or
  // explain. The wizard summary can still identify the demo product.
  const { alertShifts, owingReason } = useMemo(() => {
    const candidates = data.products.data
      ? withoutDemo(answer, data.products.data)
      : answer.filter((shift) => shift.productId !== demo.data?.productId);
    return {
      alertShifts: candidates.filter((shift) => inOverviewPeriod(shift, today)),
      owingReason: reasonMissingShifts(candidates),
    };
  }, [answer, data.products.data, demo.data?.productId, today]);
  // Production totals and setup require a verified catalog (spec 2026-10-21).
  const shifts = data.products.data ? alertShifts : NO_SHIFTS;
  const shiftsState = blockState(data.shifts);
  const productionState = blockState(data.shifts, data.products);
  const linesState = blockState(data.lines);
  const days = useMemo(() => recentDays(shifts, today, 7), [shifts, today]);
  const todayFigures = dayFigures(shifts, today);
  // The host frees a revoked device's slot: the devices list (an administrator's) says which.
  const revoked = useMemo(
    () => revokedDeviceIds(admin ? data.devices.data : undefined),
    [admin, data.devices.data],
  );
  const cards = useMemo(
    () =>
      lineCards(
        alertShifts,
        data.lines.data ?? [],
        data.products.data ?? [],
        nowMs,
        today,
        revoked,
      ),
    [alertShifts, data.lines.data, data.products.data, nowMs, today, revoked],
  );

  const sources = [data.conflicts, data.backups, data.license, ...(admin ? [data.devices] : [])];
  const failed = sources.filter((query) => query.isError);
  const stale = data.hostDown || data.shifts.isRefetchError;
  const hasClock = !data.hostDown && hostNowMs(data.backups) !== null;
  const live = !stale && hasClock;
  const conflictsPage = data.conflicts.data;
  const conflictsCached = data.hostDown || data.conflicts.isRefetchError;
  const readAt = (ms: number) => formatWhen(new Date(ms).toISOString(), zone);
  const items = attentionItems({
    conflicts:
      conflictsPage === undefined
        ? null
        : {
            total: conflictsPage.total,
            cachedAt: conflictsCached ? readAt(data.conflicts.dataUpdatedAt) : null,
            oldestDetectedAt:
              !conflictsCached &&
              hasClock &&
              conflictsPage.pageCount === 1 &&
              conflictsPage.items.length > 0
                ? (conflictsPage.items
                    .map((conflict) => conflict.detectedAt)
                    .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null)
                : null,
          },
    devices: admin && hasClock && data.devices.isSuccess ? data.devices.data : null,
    backups: data.backups.data ?? null,
    backupsCachedAt: !hasClock && data.backups.data ? readAt(data.backups.dataUpdatedAt) : null,
    license: data.license.data ?? null,
    settings: settings.data ?? null,
    idleLines: live
      ? cards
          .filter((card) => card.status === "idle" && card.shift !== null)
          .map((card) => ({
            lineName: card.line.name,
            shiftId: card.shift?.id ?? "",
            minutes: card.idleMinutes ?? 0,
          }))
      : [],
    silentParticipants: live
      ? silentParticipants(alertShifts, data.lines.data ?? [], nowMs, revoked)
      : [],
    waitingShifts: waitingOnAbsentDevices(alertShifts, revoked),
    reasonMissing: owingReason,
    nowMs,
    pcNowMs: Date.now(),
    format: (instant) => zoneClock(new Date(instant), zone).hm,
  });

  const retry = data.refetchAll;
  const asOf = zoneClock(new Date(data.updatedAt || Date.now()), zone);
  const loading = productionState === "loading";
  const schedule = (
    <ShiftsPanel
      loading={shiftsState === "loading"}
      stale={stale}
      today={shiftDayRow(allShifts, today, true)}
      tomorrow={shiftDayRow(allShifts, data.tomorrow, false)}
    />
  );
  const steps = firstSteps({
    org: data.org.data ?? null,
    lines: data.lines.data ?? [],
    devices: admin ? (data.devices.data ?? null) : null,
    products: (data.products.data ?? []).filter((product) => product.demo !== true),
    shifts,
  });

  // A quiet week alone cannot distinguish a new installation from an established site.
  const setup =
    canEdit &&
    productionState === "ready" &&
    data.lines.isSuccess &&
    !stale &&
    shifts.length === 0 &&
    steps.some((step) => (step.id === "line" || step.id === "products") && step.done === false);
  return (
    <>
      <PageHeader
        className="ov-header"
        title={t("office.overview.title")}
        description={
          <span className="ov-updated" aria-live="off">
            <span>{civilHeading(today)}</span>
            {!stale && data.updatedAt > 0 && (
              <span>{t("office.overview.updated", { time: asOf.hms })}</span>
            )}
            <span>{asOf.offset}</span>
          </span>
        }
        actions={
          <>
            <Button
              variant="secondary"
              icon={<OfficeIcon name="search" />}
              onClick={() => void navigate("/codes")}
            >
              {t("office.overview.actions.searchCodes")}
            </Button>
            {canPlan && !setup && (
              <Button icon={<OfficeIcon name="plus" />} onClick={plan}>
                {t("office.overview.actions.planShift")}
              </Button>
            )}
          </>
        }
      />
      {notice && (
        <Alert tone="ok" id={noticeId} tabIndex={-1}>
          {notice}
        </Alert>
      )}
      {/*
        One polite region for the page's warnings (extension point T4 of the license spec): the
        license's and the host address's in the open, the copies' for the ear only (their list
        row is in «Требует внимания»). It is on the screen from the start, empty, so each
        warning is heard once.
      */}
      <div className="backup-alerts" aria-live="polite">
        <OverviewLicense />
        <DemoDataNotice summary={demo.isSuccess ? demo.data : undefined} />
        <OverviewBackups />
        {admin && <HostAddressNotice />}
      </div>
      {stale && (
        <Alert
          tone="warn"
          role="status"
          title={t(
            data.hostDown ? "office.overview.offline.title" : "office.overview.offline.refresh",
          )}
          action={
            <Button variant="secondary" onClick={retry}>
              {t("office.overview.offline.retry")}
            </Button>
          }
        >
          {data.updatedAt > 0
            ? t("office.overview.offline.text", { time: asOf.hm })
            : t("office.overview.offline.textNoTime")}
        </Alert>
      )}
      <div className="ov-page">
        <AttentionPanel
          loading={sources.some((query) => query.isPending)}
          failure={
            failed[0] && !data.hostDown
              ? {
                  title: t(
                    data.conflicts.isError && failed.length === 1
                      ? "office.overview.attention.conflicts.error"
                      : "office.overview.attention.errorTitle",
                  ),
                  error: failed[0].error,
                }
              : null
          }
          items={items}
          onRetry={retry}
        />
        {productionState === "error" ? (
          <>
            {!data.hostDown && (
              <BlockError
                title={t(
                  shiftsState === "error"
                    ? "office.overview.shifts.errorTitle"
                    : "office.overview.shifts.productError",
                )}
                error={shiftsState === "error" ? data.shifts.error : data.products.error}
                onRetry={retry}
              />
            )}
            {shiftsState !== "error" && schedule}
          </>
        ) : setup ? (
          <FirstSteps
            steps={steps}
            addLine={() => {
              setNotice(null);
              setDialog("line");
            }}
          />
        ) : (
          <>
            <LineCards
              state={loading ? "loading" : linesState}
              error={data.lines.error}
              onRetry={retry}
              cards={cards}
              products={data.products.data ?? []}
              zone={zone}
              today={today}
              stale={stale}
              hasClock={hasClock}
            />
            <div className="ov-summary">
              <div className="ov-panel ov-output">
                <KpiStrip loading={loading} today={todayFigures} asOf={asOf.hm} />
                <OutputChart loading={loading} days={days} asOf={asOf.hm} />
              </div>
              {schedule}
            </div>
          </>
        )}
        <SystemPanel data={data} />
      </div>
      {canPlan && dialog === "shift" && (
        <ShiftCreateDrawer
          onClose={() => setDialog(null)}
          onSaved={(shift) => {
            setDialog(null);
            setNotice(t("office.shifts.created", { number: shift.number }));
            refreshShifts();
          }}
          onReload={() => {
            setDialog(null);
            refreshShifts();
          }}
          onOutdated={refreshShifts}
        />
      )}
      {canEdit && dialog === "line" && (
        <LineDialog
          mode={{ kind: "create" }}
          onClose={() => setDialog(null)}
          onSaved={(line) => {
            // A retry that still sees the old list must not undo the saved line.
            void queryClient
              .cancelQueries({ queryKey: officeKeys.lines })
              .then(() => storeLine(line));
            setDialog(null);
            setNotice(t("office.lines.created", { name: line.name }));
          }}
          onReload={() => {
            setDialog(null);
            void data.lines.refetch();
          }}
        />
      )}
    </>
  );
}

/**
 * The license's warnings where the office opens (spec §9.5: «Обзор» repeats
 * the band's warnings, and the band is empty here); «Скрыть» hides a light
 * one for the session on both.
 */
function OverviewLicense() {
  const shown = useLicenseNotices();
  if (shown === null) return null;
  return <LicenseNotices {...shown} />;
}

/**
 * The backup warnings in the page's polite region, for the ear only: the copies' row of
 * «Требует внимания» is what the eye reads, and the polite region keeps a failed copy announced
 * once (plan РК: a failed copy is visible, not a line in a log). Nothing while the state loads or
 * when it does not warn. The organization's profile is read only when a warning has a time to
 * write (a restore that holds the facts).
 */
function OverviewBackups() {
  const backups = useOfficeQuery(officeKeys.backups, (api, token) => api.getBackups(token));
  const time = useBackupTime(backups.isSuccess && backups.data.restoreHold !== null);
  const state = backups.isSuccess && time.ready ? backups.data : null;
  if (state === null || backupWarnings(state).length === 0) return null;
  return (
    <div className="ov-visually-hidden">
      <BackupWarnings state={state} format={time.format} />
    </div>
  );
}
