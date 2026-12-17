import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Alert, SectionHeader } from "@markiro/ui";

import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import { BankAccountsPanel } from "../legal/BankAccountsPanel.js";
import { BillingReadiness } from "../legal/BillingReadiness.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import { SellerProfile } from "./SellerProfile.js";
import "./organization.css";
import { getDadataStatus } from "../legal/dadata.js";
import {
  archiveOperatorBankAccount,
  createOperatorBankAccount,
  getOperatorBillingProfile,
  listOperatorBankAccounts,
  setOperatorBillingProfile,
  setOperatorDefaultBankAccount,
} from "./api.js";

const PROFILE_KEY = ["platform", "billing", "operator-profile"] as const;
const ACCOUNTS_KEY = ["platform", "billing", "operator-accounts"] as const;

export function OrganizationPage() {
  const { t } = useTranslation();
  const principal = usePlatformPrincipal();
  const queryClient = useQueryClient();
  const canRead = principal.capabilities.includes("billing.read");
  const canWrite = principal.capabilities.includes("billing.write");
  const profile = useQuery({
    queryKey: PROFILE_KEY,
    queryFn: getOperatorBillingProfile,
    enabled: canRead,
  });
  const accounts = useQuery({
    queryKey: ACCOUNTS_KEY,
    queryFn: listOperatorBankAccounts,
    enabled: canRead,
  });
  const dadata = useQuery({
    queryKey: ["platform", "suggestions", "status"],
    queryFn: getDadataStatus,
    enabled: canRead,
  });
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: PROFILE_KEY }),
      queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY }),
    ]);
  };
  const saveProfile = useMutation({
    mutationFn: setOperatorBillingProfile,
    onSuccess: refresh,
  });
  const createAccount = useMutation({ mutationFn: createOperatorBankAccount, onSuccess: refresh });
  const setDefault = useMutation({
    mutationFn: setOperatorDefaultBankAccount,
    onSuccess: refresh,
  });
  const archive = useMutation({
    mutationFn: ({ id, replacementAccountId }: { id: string; replacementAccountId?: string }) =>
      archiveOperatorBankAccount(id, replacementAccountId ? { replacementAccountId } : {}),
    onSuccess: refresh,
  });
  const busy =
    saveProfile.isPending || createAccount.isPending || setDefault.isPending || archive.isPending;

  const [saved, setSaved] = useState(false);
  useNavigationGuard(false, busy);
  return (
    <section className="registry-page organization-page">
      <SectionHeader
        title={t("legal.organization.title")}
        description={t("legal.organization.subtitle")}
      />
      {!canRead ? <Alert tone="warn">{t("legal.noAccess")}</Alert> : null}
      {canRead ? (
        <PanelState
          loading={profile.isPending || accounts.isPending}
          empty={false}
          error={profile.error ?? accounts.error}
          onRetry={() => {
            void profile.refetch();
            void accounts.refetch();
            void dadata.refetch();
          }}
        >
          {saved && <Alert tone="ok">{t("legal.saved")}</Alert>}
          <div className="record-layout">
            <SellerProfile
              profile={profile.data ?? null}
              canWrite={canWrite}
              busy={busy}
              onEdit={() => setSaved(false)}
              onSave={async (input) => {
                await saveProfile.mutateAsync(input);
                setSaved(true);
              }}
            />
            <aside className="record-side">
              <BillingReadiness
                scope="operator"
                profile={profile.data ?? null}
                accounts={accounts.data ?? []}
              />
              {!dadata.isPending && (
                <p className="organization-dadata">
                  {t("legal.dadata.health." + (dadata.error ? "unavailable" : dadata.data.status))}
                </p>
              )}
            </aside>
          </div>
          <BankAccountsPanel
            scope="operator"
            accounts={accounts.data ?? []}
            canWrite={canWrite}
            busy={busy}
            onCreate={(input) => createAccount.mutateAsync(input)}
            onSetDefault={(id) => setDefault.mutateAsync(id)}
            onArchive={(id, replacementAccountId) =>
              archive.mutateAsync({ id, ...(replacementAccountId ? { replacementAccountId } : {}) })
            }
          />
        </PanelState>
      ) : null}
    </section>
  );
}
