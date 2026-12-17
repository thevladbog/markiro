import { Alert, Button, Spinner, StatusChip } from "@markiro/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { CatalogDrawer } from "../catalog/CatalogDrawer.js";
import { useCommerceFormat } from "../commerce/format.js";
import { getServicePeriod, type ServicePeriodDetail } from "./api.js";
import { CorrectUsageForm } from "./CorrectUsageForm.js";
import { ExternalApprovalForm } from "./ExternalApprovalForm.js";
import { PostUsageForm } from "./PostUsageForm.js";

export function PeriodStatus({ state }: { state: ServicePeriodDetail["state"] }) {
  const { t } = useTranslation();
  const phases = { upcoming: "planned", active: "active", expired: "done" } as const;
  return <StatusChip phase={phases[state]} label={t("servicePeriods.state." + state)} />;
}

export function ServicePeriodDrawer({
  periodId,
  tenantName,
  canWriteUsage,
  canApprove,
  onClose,
}: {
  periodId: string;
  tenantName: string;
  canWriteUsage: boolean;
  canApprove: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { date, time } = useCommerceFormat();
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: ["platform", "service-periods", periodId],
    queryFn: () => getServicePeriod(periodId),
  });
  const period = detail.data;
  const [usageDirty, setUsageDirty] = useState(false);
  const [approvalDirty, setApprovalDirty] = useState(false);
  const [correctionDirty, setCorrectionDirty] = useState(false);
  const [correctionId, setCorrectionId] = useState<string | null>(null);
  function closeCorrection() {
    setCorrectionId(null);
    setCorrectionDirty(false);
  }
  const refresh = () =>
    void client.invalidateQueries({ queryKey: ["platform", "service-periods"] });
  const minutes = (count: number) => t("servicePeriods.minutes", { count });
  const moment = (value: string) => date(value) + " · " + time(value);
  return (
    <CatalogDrawer
      title={
        period
          ? i18n.language.startsWith("ru")
            ? period.nameRu
            : period.nameEn
          : t("servicePeriods.detailTitle")
      }
      description={tenantName}
      dirty={usageDirty || approvalDirty || correctionDirty}
      busy={false}
      onClose={onClose}
      closeLabel={t("servicePeriods.close")}
    >
      {detail.isPending ? <Spinner label={t("servicePeriods.loading")} /> : null}
      {detail.isError ? (
        <Alert tone="error">
          {t("servicePeriods.loadError")}{" "}
          <Button variant="ghost" onClick={() => void detail.refetch()}>
            {t("offerWorkspace.retry")}
          </Button>
        </Alert>
      ) : null}
      {period ? (
        <div className="period-record">
          <section className="period-overview">
            <header>
              <h3>
                {date(period.startsAt)} — {date(period.endsAt)}
              </h3>
              <PeriodStatus state={period.state} />
            </header>
            <dl className="period-balance">
              <div>
                <dt>{t("servicePeriods.included")}</dt>
                <dd>{minutes(period.balance.included)}</dd>
              </div>
              <div>
                <dt>{t("servicePeriods.approved")}</dt>
                <dd>{minutes(period.balance.externallyApproved)}</dd>
              </div>
              <div>
                <dt>{t("servicePeriods.consumed")}</dt>
                <dd>{minutes(period.balance.consumed)}</dd>
              </div>
              <div>
                <dt>{t("servicePeriods.remaining")}</dt>
                <dd>{minutes(period.balance.remaining)}</dd>
              </div>
            </dl>
            <small>
              {t("servicePeriods.revision")} {period.revision} · {t("servicePeriods.timezone")}
            </small>
          </section>
          {canWriteUsage && (
            <PostUsageForm
              periodId={periodId}
              revision={period.revision}
              onSuccess={refresh}
              onDirtyChange={setUsageDirty}
            />
          )}
          <section>
            <h3>{t("servicePeriods.ledger")}</h3>
            {period.entries.length ? (
              <ol className="period-history">
                {period.entries.map((entry) => (
                  <li key={entry.id}>
                    <header>
                      <strong>{entry.workReference}</strong>
                      <span>{t("servicePeriods.classification." + entry.classification)}</span>
                    </header>
                    {entry.kind === "correction" && (
                      <strong>{t("servicePeriods.correction.title")}</strong>
                    )}
                    <p>{entry.description}</p>
                    <div className="period-deltas">
                      <span>
                        {t("servicePeriods.actual")} <b>{minutes(entry.actualMinutesDelta)}</b>
                      </span>
                      <span>
                        {t("servicePeriods.consumed")} <b>{minutes(entry.allowanceMinutesDelta)}</b>
                      </span>
                    </div>
                    <small>
                      {t("servicePeriods.performed")} {moment(entry.performedAt)} ·{" "}
                      {t("servicePeriods.posted")} {moment(entry.postedAt)}
                    </small>
                    {entry.internalNote ? (
                      <p className="period-note">
                        {t("servicePeriods.internalNote", { note: entry.internalNote })}
                      </p>
                    ) : null}
                    {canWriteUsage &&
                      entry.kind === "usage" &&
                      (entry.id === correctionId ? (
                        <CorrectUsageForm
                          periodId={periodId}
                          revision={period.revision}
                          entry={entry}
                          onCancel={closeCorrection}
                          onSuccess={() => {
                            closeCorrection();
                            refresh();
                          }}
                          onDirtyChange={setCorrectionDirty}
                        />
                      ) : (
                        <Button
                          variant="secondary"
                          disabled={correctionDirty}
                          onClick={() => setCorrectionId(entry.id)}
                        >
                          {t("servicePeriods.correction.open")}
                        </Button>
                      ))}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="document-note">{t("servicePeriods.emptyLedger")}</p>
            )}
          </section>
          {canApprove && period.approvals.length > 0 ? (
            <section>
              <h3>{t("servicePeriods.approvals")}</h3>
              <ol className="period-history">
                {period.approvals.map((approval) => (
                  <li key={approval.id}>
                    <header>
                      <strong>{approval.externalReference}</strong>
                      <b>{minutes(approval.minuteDelta)}</b>
                    </header>
                    <p>{approval.reason}</p>
                    <small>
                      {t(
                        approval.kind === "approval"
                          ? "servicePeriods.confirmed"
                          : "servicePeriods.withdrawn",
                      )}{" "}
                      {moment(approval.approvedAt)}
                    </small>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {canApprove && (
            <ExternalApprovalForm
              periodId={periodId}
              revision={period.revision}
              onSuccess={refresh}
              onDirtyChange={setApprovalDirty}
            />
          )}
        </div>
      ) : null}
    </CatalogDrawer>
  );
}
