import { Alert } from "@markiro/ui";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { officeKeys, useOfficeQuery } from "../office-query.js";
import { LoadError, PageLoading } from "../page-state.js";

// Office invalidates the shared license query on host revisions. Never start
// an exchange from a saved connection while the license is unknown.
export function useChzAccess() {
  const { t } = useTranslation();
  const license = useOfficeQuery(officeKeys.license, (api, token) => api.getLicense(token), {
    staleTime: 60_000,
  });
  if (license.isError) {
    return {
      allowed: false,
      notice: <LoadError error={license.error} onRetry={() => void license.refetch()} />,
    };
  }
  if (license.isPending) return { allowed: false, pending: true, notice: <PageLoading /> };
  if (license.data.features.chzIntegration !== true) {
    return {
      allowed: false,
      notice: (
        <Alert tone="warn">
          {t("office.chz.errors.feature_disabled")}{" "}
          <Link to="/about#license">{t("office.about.license.title")}</Link>
        </Alert>
      ),
    };
  }
  return { allowed: true, notice: null };
}
