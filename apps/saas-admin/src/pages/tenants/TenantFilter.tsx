import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Combobox } from "@markiro/ui";
import { useTranslation } from "react-i18next";
import { getTenant, listTenants } from "./api.js";

export function useTenantFilterPage(page: number) {
  return useQuery({
    queryKey: ["platform", "tenants", "filter", page],
    queryFn: () => listTenants({ page, limit: 100 }),
  });
}

export function TenantFilter({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string, label: string) => void;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const tenants = useTenantFilterPage(page);
  const needsName =
    !!value && tenants.isSuccess && !tenants.data.items.some((item) => item.id === value);
  const canResolve = needsName && !/[\\/?#%]/.test(value) && value !== "." && value !== "..";
  const selected = useQuery({
    queryKey: ["platform", "tenants", value],
    queryFn: () => getTenant(value),
    enabled: canResolve,
  });
  const options = (tenants.data?.items ?? []).map((item) => ({
    value: item.id,
    label: item.name,
    description: item.slug,
  }));
  if (value && !options.some((item) => item.value === value))
    options.unshift({
      value,
      label:
        selected.data?.tenant.id === value
          ? selected.data.tenant.name
          : t("operationsUI.tenantScope"),
      description: selected.data?.tenant.id === value ? selected.data.tenant.slug : "",
    });
  return (
    <Combobox
      label={label}
      value={value}
      onValueChange={(id) =>
        onChange(id, options.find((option) => option.value === id)?.label ?? id)
      }
      options={[{ value: "", label: t("offerWorkspace.allTenants") }, ...options]}
      placeholder={t("offerWorkspace.allTenants")}
      searchPlaceholder={t("offerWorkspace.searchTenant")}
      emptyText={t("offerWorkspace.noTenants")}
      loadingText={t("shell.routeLoading")}
      loading={tenants.isPending}
      {...(tenants.error || selected.error ? { error: t("offerWorkspace.errors.tenants") } : {})}
      footer={
        <div className="offer-pagination">
          {tenants.error || selected.error ? (
            <Button
              variant="secondary"
              onClick={() => {
                void tenants.refetch();
                if (canResolve) void selected.refetch();
              }}
            >
              {t("offerWorkspace.retry")}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            disabled={page === 1 || tenants.isFetching}
            onClick={() => setPage(page - 1)}
          >
            {t("offerWorkspace.previous")}
          </Button>
          <span>{t("offerWorkspace.page", { page })}</span>
          <Button
            variant="secondary"
            disabled={tenants.isFetching || page * 100 >= (tenants.data?.total ?? 0)}
            onClick={() => setPage(page + 1)}
          >
            {t("offerWorkspace.next")}
          </Button>
        </div>
      }
    />
  );
}
