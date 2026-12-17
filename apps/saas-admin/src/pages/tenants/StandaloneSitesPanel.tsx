import { DetailTable, type DetailColumn } from "../../components/DetailTable.js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Alert, Button, Card, StatusChip } from "@markiro/ui";
import type { StandaloneSite } from "@markiro/platform-contracts";

import { getStandaloneSites } from "./standalone-api.js";
import { licensePhase, standaloneSitesKey, useStandaloneDate } from "./standalone-format.js";
import { StandaloneIssuanceHistory } from "./StandaloneIssuanceHistory.js";
import { StandaloneLicenseIssue } from "./StandaloneLicenseIssue.js";
import { StandaloneSiteRegistration } from "./StandaloneSiteRegistration.js";

/** «Автоном: площадки и офлайн-лицензии» (spec 2026-10-13 §6.2). */
export function StandaloneSitesPanel({ tenantId }: { tenantId: string }) {
  const { t } = useTranslation();
  const formatDate = useStandaloneDate();
  const query = useQuery({
    queryKey: standaloneSitesKey(tenantId),
    queryFn: () => getStandaloneSites(tenantId),
  });
  const [historyFor, setHistoryFor] = useState<StandaloneSite | null>(null);
  const [issuingFor, setIssuingFor] = useState<StandaloneSite | null>(null);
  const [registering, setRegistering] = useState(false);
  const now = new Date();
  const columns: DetailColumn<StandaloneSite>[] = [
    {
      key: "name",
      title: t("tenants.detail.standalone.columns.name"),
      render: (site) => site.name,
    },
    {
      key: "host",
      title: t("tenants.detail.standalone.columns.host"),
      width: 102,
      mono: true,
      render: (site) => site.hostId.slice(0, 8),
    },
    {
      key: "inn",
      title: t("tenants.detail.standalone.columns.inn"),
      width: 130,
      mono: true,
      render: (site) => site.requestInn ?? t("tenants.detail.standalone.noValue"),
    },
    {
      key: "lead",
      title: t("tenants.detail.standalone.columns.lead"),
      wrap: true,
      render: (site) => <SiteLead site={site} />,
    },
    {
      key: "license",
      title: t("tenants.detail.standalone.columns.license"),
      width: 208,
      wrap: true,
      render: (site) => {
        const phase = licensePhase(site, now);
        return (
          <span className="standalone-license-cell">
            <StatusChip phase={phase} label={t(`tenants.detail.standalone.phase.${phase}`)} wrap />{" "}
            {site.latestIssuance ? (
              <span>
                {t("tenants.detail.standalone.licenseLine", {
                  sequence: site.latestIssuance.sequence,
                  validUntil: formatDate(site.latestIssuance.validUntil),
                })}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "actions",
      title: t("tenants.detail.standalone.columns.actions"),
      width: 158,
      render: (site) => (
        <span className="standalone-site-actions">
          <Button
            size="compact"
            disabled={!query.data?.signingConfigured}
            aria-label={t("tenants.detail.standalone.issue.openLabel", { name: site.name })}
            onClick={() => setIssuingFor(site)}
          >
            {t("tenants.detail.standalone.issue.open")}
          </Button>{" "}
          <Button
            variant="secondary"
            size="compact"
            aria-label={t("tenants.detail.standalone.history.openLabel", { name: site.name })}
            onClick={() => setHistoryFor(site)}
          >
            {t("tenants.detail.standalone.history.open")}
          </Button>
        </span>
      ),
    },
  ];
  return (
    <Card
      title={t("tenants.detail.standalone.title")}
      titleAs="h3"
      className="standalone-sites-panel"
      actions={
        <Button variant="secondary" disabled={!query.data} onClick={() => setRegistering(true)}>
          {t("tenants.detail.standalone.register.open")}
        </Button>
      }
    >
      <p>{t("tenants.detail.standalone.description")}</p>
      {query.isPending ? (
        <p role="status">{t("tenants.detail.standalone.loading")}</p>
      ) : !query.data ? (
        <Alert
          tone="error"
          action={
            <Button size="compact" variant="secondary" onClick={() => void query.refetch()}>
              {t("tenants.detail.standalone.retry")}
            </Button>
          }
        >
          {t("tenants.detail.standalone.loadError")}
        </Alert>
      ) : (
        <>
          {!query.data.signingConfigured ? (
            <Alert tone="info">{t("tenants.detail.standalone.signingUnavailable")}</Alert>
          ) : null}
          {query.data.issuanceSource === "offline_assignments" ? (
            <Alert tone="info">{t("tenants.detail.standalone.assignmentsTenant")}</Alert>
          ) : null}
          {query.data.sites
            .filter((site) => licensePhase(site, now) === "attention")
            .map((site) => (
              <Alert key={`renewal-${site.id}`} tone="warn">
                {t("tenants.detail.standalone.renewalDue", {
                  name: site.name,
                  validUntil: site.latestIssuance ? formatDate(site.latestIssuance.validUntil) : "",
                })}
              </Alert>
            ))}
          <DetailTable
            columns={columns}
            rows={query.data.sites}
            getRowKey={(site) => site.id}
            empty={t("tenants.detail.standalone.empty")}
            scrollLabel={t("tenants.detail.standalone.scrollLabel")}
          />
        </>
      )}
      {historyFor ? (
        <StandaloneIssuanceHistory
          tenantId={tenantId}
          site={historyFor}
          onClose={() => setHistoryFor(null)}
        />
      ) : null}
      {issuingFor ? (
        <StandaloneLicenseIssue
          tenantId={tenantId}
          site={issuingFor}
          source={query.data?.issuanceSource ?? "subscription"}
          onClose={() => setIssuingFor(null)}
        />
      ) : null}
      {registering && query.data ? (
        <StandaloneSiteRegistration
          tenantId={tenantId}
          sites={query.data.sites}
          onClose={() => setRegistering(false)}
        />
      ) : null}
    </Card>
  );
}

/**
 * The landing lead with the site's request INN (spec 2026-10-20 §15.6): linked when
 * the activation request matched it; several, or one of another tenant, are left to
 * the operator in «Заявки» — never chosen here.
 */
function SiteLead({ site }: { site: StandaloneSite }) {
  const { t } = useTranslation();
  const link = site.leadLink;
  if (link === null || site.requestInn === null) return null;
  const [leadId] = link.leadIds;
  if (link.state === "linked" && leadId)
    return <Link to={`/leads/${leadId}`}>{t("tenants.detail.standalone.lead.linked")}</Link>;
  if (link.state === "unresolved")
    return (
      <span>
        {t("tenants.detail.standalone.lead.unresolved", { count: link.leadIds.length })}{" "}
        <Link to={`/leads?search=${encodeURIComponent(site.requestInn)}`}>
          {t("tenants.detail.standalone.lead.unresolvedLink", { inn: site.requestInn })}
        </Link>
      </span>
    );
  return <span>{t("tenants.detail.standalone.lead.none")}</span>;
}
