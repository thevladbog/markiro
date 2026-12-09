import { Alert, Card, DefinitionGrid, PageHeader } from "@markiro/ui";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useParams } from "react-router";

import { useOfficeQuery } from "../../office-query.js";
import { LoadError, PageLoading } from "../../page-state.js";
import { shiftCardPath } from "../../shifts/shift-card.js";
import { documentNumber } from "./model.js";
import {
  ChzState,
  Contour,
  DOCUMENTS_PATH,
  History,
  RegistryBack,
  count,
  formatUpdated,
} from "./shared.js";

export function ChzAggregationRecordPage() {
  const { id = "" } = useParams();
  const { t } = useTranslation();
  const location = useLocation();
  const record = useOfficeQuery(["office", "chz-aggregation-document", id], (api, token) =>
    api.getChzAggregationDocument(token, id),
  );
  if (record.isPending || record.isError) {
    return (
      <div className="chz-documents">
        <RegistryBack fallbackTab="aggregation" />
        <PageHeader title={t("office.chzDocuments.type.aggregation")} />
        {record.isPending ? (
          <PageLoading />
        ) : (
          <LoadError error={record.error} onRetry={() => void record.refetch()} />
        )}
      </div>
    );
  }
  const {
    document,
    participantInn,
    productGroup,
    digest,
    aggregateCount,
    remoteStatus,
    history,
    errors,
    state,
  } = record.data;
  const locationState: unknown = location.state;
  const shift =
    document.shiftId === null ? null : (
      <Link
        to={shiftCardPath(document.shiftId)}
        state={{
          chzDocumentPath: `${DOCUMENTS_PATH}/aggregation/${id}`,
          chzDocumentState: locationState,
        }}
      >
        {document.shiftNumber === null
          ? t("office.chzDocuments.openShift")
          : t("office.chzDocuments.shift", { number: document.shiftNumber })}
      </Link>
    );
  return (
    <div className="chz-documents">
      <RegistryBack fallbackTab="aggregation" />
      <PageHeader
        title={t("office.chzDocuments.detail.aggregationTitle", {
          number: documentNumber(document.id, "aggregation"),
        })}
      />
      <div className="chz-documents__meta">
        <ChzState type="aggregation" state={document.state} />
        <Contour environment={document.environment} />
        <span className="chz-documents__muted">
          {t("office.chzDocuments.detail.created", { date: formatUpdated(document.createdAt) })}
        </span>
      </div>
      {document.state === "reconcile" && (
        <Alert tone="warn">
          {t("office.chzDocuments.detail.aggregationReconcile")} {shift}
        </Alert>
      )}
      {errors?.map((message, index) => (
        <Alert key={index} tone="error">
          {t(`office.chzDocuments.error.${message}`, { defaultValue: message })}
        </Alert>
      ))}
      <div className="chz-documents__columns">
        <Card
          title={t("office.chzDocuments.detail.aggregationInfo")}
          titleAs="h2"
          className="chz-documents__card"
        >
          <DefinitionGrid
            layout="rows"
            items={[
              {
                id: "source",
                term: t("office.chzDocuments.detail.sourceShift"),
                description: shift ?? t("office.common.none"),
              },
              {
                id: "product",
                term: t("office.chzDocuments.form.productTitle"),
                description: document.productName ?? t("office.common.none"),
              },
              {
                id: "gtin",
                term: "GTIN",
                description: document.gtin ?? t("office.common.none"),
                mono: true,
              },
              {
                id: "participant",
                term: t("office.chzDocuments.inn"),
                description: participantInn,
                mono: true,
              },
              {
                id: "level",
                term: t("office.chz.level"),
                description:
                  document.level === null
                    ? t("office.common.none")
                    : t(`office.chz.${document.level}`),
              },
              {
                id: "aggregateCount",
                term: t("office.chzDocuments.detail.aggregates"),
                description: count(aggregateCount),
              },
            ]}
          />
        </Card>
        <Card
          title={t("office.chzDocuments.detail.aggregationHistory")}
          titleAs="h2"
          className="chz-documents__card"
        >
          <History entries={history} />
        </Card>
      </div>
      <Card className="chz-documents__card">
        <details className="chz-documents__technical">
          <summary>{t("office.chzDocuments.technical")}</summary>
          <DefinitionGrid
            layout="rows"
            items={[
              {
                id: "local",
                term: t("office.chzDocuments.localId"),
                description: document.id,
                mono: true,
              },
              {
                id: "external",
                term: t("office.chzDocuments.detail.externalId"),
                description: document.externalId ?? t("office.common.none"),
                mono: true,
              },
              {
                id: "state",
                term: t("office.chzDocuments.detail.localStatus"),
                description: state,
                mono: true,
              },
              {
                id: "remote",
                term: t("office.chzDocuments.detail.chzStatus"),
                description: remoteStatus ?? t("office.common.none"),
                mono: true,
              },
              {
                id: "group",
                term: t("office.chzDocuments.productGroup"),
                description: productGroup,
                mono: true,
              },
              {
                id: "digest",
                term: t("office.chzDocuments.detail.digest"),
                description: digest,
                mono: true,
              },
            ]}
          />
        </details>
      </Card>
    </div>
  );
}
