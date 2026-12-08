import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { Badge, Button, PageHeader, Table, type TableColumn } from "@markiro/ui";

import {
  CHZ_PROBLEMS_PAGE_SIZE,
  type ChzCodeCheckProblems,
  type ChzEnvironment,
} from "../../host/chz-aggregation.js";
import { codeCheckQueryKey } from "../chz/code-checks.js";
import { formTimeZone } from "../forms/render-form.js";
import { ListCard } from "../list/ListCard.js";
import { officeKeys, useOfficeQuery } from "../office-query.js";
import { LoadError, PageLoading } from "../page-state.js";
import { instantFormat } from "./CodeCard.js";
import { RegistryTabs } from "./RegistryTabs.js";

type Problem = ChzCodeCheckProblems["rows"][number];

export function ChzCodeProblems({
  shiftId,
  number,
  environment,
  page,
  onPage,
}: {
  shiftId: string;
  number: string;
  environment: ChzEnvironment;
  page: number;
  onPage: (page: number) => void;
}) {
  const { t } = useTranslation();
  const result = useOfficeQuery(
    [...codeCheckQueryKey, environment, shiftId, "problems", page],
    (api, token) => api.getChzCodeCheckProblems(token, shiftId, environment, page),
    { refetchInterval: 10_000 },
  );
  const org = useOfficeQuery(officeKeys.org, (api, token) => api.getOrg(token));
  const format = instantFormat(formTimeZone(org.data));
  const pages = Math.max(1, Math.ceil((result.data?.total ?? 0) / CHZ_PROBLEMS_PAGE_SIZE));
  const allCodes = `/codes?${new URLSearchParams({ shift: number, shiftId, source: "local", environment })}`;
  const columns: TableColumn<Problem>[] = [
    {
      key: "code",
      title: t("office.chz.codeCheck.column.code"),
      mono: true,
      render: (row) => <Link to={`/codes?codeHash=${row.hash}&source=local`}>{row.cis}</Link>,
    },
    {
      key: "reason",
      title: t("office.chz.codeCheck.column.problem"),
      render: (row) => t(`office.chz.codeCheck.reason.${row.reason}`),
    },
    {
      key: "status",
      title: t("office.chz.codeCheck.column.status"),
      render: (row) =>
        row.status === null
          ? t("office.common.none")
          : t(`office.chz.codeCheck.status.${row.status}`, { defaultValue: row.status }),
    },
    {
      key: "expiresAt",
      title: t("office.chz.codeCheck.column.expiry"),
      render: (row) => (row.expiresAt === null ? t("office.common.none") : format(row.expiresAt)),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("office.codeSearch.title")}
        description={t("office.codeSearch.subtitle")}
      />
      <RegistryTabs active="codes" />
      <ListCard>
        <header className="chz-registry-header">
          <div className="chz-registry-header__context">
            <h2>{t("office.chz.codeCheck.shiftTitle", { number })}</h2>
            <p>
              {t("office.chz.codeCheck.contour", { environment: t(`office.chz.${environment}`) })}
            </p>
          </div>
          <div className="chz-registry-header__filters">
            <Badge tone="neutral">{t("office.chz.codeCheck.filter")}</Badge>
            <Link to={allCodes}>{t("office.chz.codeCheck.all")}</Link>
          </div>
        </header>
        {result.isPending && <PageLoading />}
        {result.isError && <LoadError error={result.error} onRetry={() => void result.refetch()} />}
        {result.isSuccess && (
          <>
            <Table
              columns={columns}
              rows={result.data.rows}
              getRowKey={(row) => row.hash}
              scrollLabel={t("office.chz.codeCheck.filter")}
              empty={<p>{t("office.chz.codeCheck.empty")}</p>}
            />
            <div className="chz-check-pager">
              <span>{t("office.chz.codeCheck.found", { count: result.data.total })}</span>
              {(pages > 1 || page > 1) && (
                <>
                  <Button
                    size="compact"
                    variant="secondary"
                    disabled={page === 1}
                    onClick={() => onPage(Math.min(page - 1, pages))}
                  >
                    {t("office.common.pagination.previous")}
                  </Button>
                  <span>{t("office.chz.codeCheck.page", { page, pages })}</span>
                  <Button
                    size="compact"
                    variant="secondary"
                    disabled={page >= pages}
                    onClick={() => onPage(page + 1)}
                  >
                    {t("office.common.pagination.next")}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </ListCard>
    </>
  );
}
