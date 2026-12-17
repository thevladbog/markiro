import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { platformRoleSchema } from "@markiro/platform-contracts";
import { Alert, Button, ConfirmDialog, Select, SidePanel, StatusChip } from "@markiro/ui";
import { ApiRequestError } from "../../api/client.js";
import { RecordIdentifier } from "../../components/RecordIdentifier.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import { Facts } from "../commerce/Registry.js";
import {
  changePlatformRole,
  recoverPlatformTwoFactor,
  renewPlatformActivation,
  suspendPlatformUser,
  type PlatformRole,
  type PlatformUser,
} from "./api.js";

export function MemberStatus({ status }: { status: PlatformUser["status"] }) {
  const { t } = useTranslation();
  const phases = { active: "active", suspended: "retired", invited: "planned" } as const;
  return <StatusChip phase={phases[status]} label={t("team.statuses." + status)} />;
}
type Action =
  { kind: "changeRole"; role: PlatformRole } | { kind: "renew" | "recover2fa" | "suspend" };

export function TeamMemberPanel({
  user,
  self,
  lastAdmin,
  onClose,
}: {
  user: PlatformUser;
  self: boolean;
  lastAdmin: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [action, setAction] = useState<Action | null>(null);
  const [nextRole, setNextRole] = useState<PlatformRole | null>(null);
  const roleChanged = nextRole !== null && nextRole !== user.role && !lastAdmin;
  const change = useMutation({
    mutationFn: async (request: Action) => {
      switch (request.kind) {
        case "changeRole":
          await changePlatformRole(user.id, request.role);
          break;
        case "suspend":
          await suspendPlatformUser(user.id);
          break;
        case "renew":
          await renewPlatformActivation(user.id);
          break;
        case "recover2fa":
          await recoverPlatformTwoFactor(user.id);
          break;
      }
    },
    onSuccess: async (_, request) => {
      if (request.kind === "changeRole") setNextRole(null);
      setAction(null);
      await client.invalidateQueries({ queryKey: ["platform", "team"] });
      if (self) await client.invalidateQueries({ queryKey: ["platform", "me"] });
    },
  });
  const guard = useNavigationGuard(roleChanged, change.isPending);
  function ask(request: Action) {
    change.reset();
    setAction(request);
  }
  return (
    <SidePanel
      open
      className="team-panel"
      title={user.name}
      description={user.email === user.name ? undefined : user.email}
      closeLabel={t("team.close")}
      busy={change.isPending}
      onClose={() => guard.requestProtectedAction(onClose)}
    >
      <div className="team-editor">
        <Facts
          rows={[
            [t("team.status"), <MemberStatus key="status" status={user.status} />],
            [t("team.id"), <RecordIdentifier key="id" value={user.id} label={t("team.copy")} />],
            [
              t("team.created"),
              new Intl.DateTimeFormat(i18n.language, { dateStyle: "long" }).format(
                new Date(user.createdAt),
              ),
            ],
            [t("team.factor"), t(user.twoFactorReady ? "team.enabled" : "team.disabled")],
          ]}
        />
        <Select
          label={t("team.role")}
          aria-label={t("team.roleFor", { email: user.email })}
          value={roleChanged ? nextRole : user.role}
          disabled={lastAdmin || change.isPending}
          options={platformRoleSchema.options.map((value) => ({
            value,
            label: t("roles." + value),
          }))}
          onValueChange={(role) => {
            change.reset();
            setNextRole(role);
          }}
        />
        {roleChanged && (
          <div className="team-buttons">
            <Button
              disabled={change.isPending}
              onClick={() => ask({ kind: "changeRole", role: nextRole })}
            >
              {t("team.changeRole")}
            </Button>
            <Button variant="ghost" disabled={change.isPending} onClick={() => setNextRole(null)}>
              {t("team.cancel")}
            </Button>
          </div>
        )}
        {lastAdmin && <Alert tone="info">{t("team.lastAdmin")}</Alert>}
        {change.isSuccess && <Alert tone="ok">{t("team.result." + change.variables.kind)}</Alert>}
        {(user.status !== "suspended" || user.twoFactorReady) && !roleChanged && (
          <section className="team-access">
            <h3>{t("team.actions")}</h3>
            <div className="team-buttons">
              {user.status === "invited" && (
                <Button disabled={change.isPending} onClick={() => ask({ kind: "renew" })}>
                  {t("team.renew")}
                </Button>
              )}
              {user.twoFactorReady && (
                <Button
                  variant="secondary"
                  disabled={change.isPending}
                  onClick={() => ask({ kind: "recover2fa" })}
                >
                  {t("team.recover2fa")}
                </Button>
              )}
              {user.status === "active" && (
                <Button
                  variant="destructive-outline"
                  disabled={change.isPending || lastAdmin}
                  onClick={() => ask({ kind: "suspend" })}
                >
                  {t("team.suspend")}
                </Button>
              )}
            </div>
          </section>
        )}
      </div>
      {action && (
        <ConfirmDialog
          open
          busy={change.isPending}
          tone={
            action.kind === "suspend" || action.kind === "recover2fa" ? "destructive" : "default"
          }
          title={t("team." + action.kind)}
          entity={user.email}
          description={t("team.confirm." + action.kind, {
            role: action.kind === "changeRole" ? t("roles." + action.role) : "",
          })}
          confirmLabel={t("team." + action.kind)}
          cancelLabel={t("team.cancel")}
          error={
            change.isError
              ? t(
                  change.error instanceof ApiRequestError &&
                    change.error.code === "last_active_admin"
                    ? "team.lastAdmin"
                    : "team.actionFailed",
                )
              : null
          }
          onCancel={() => setAction(null)}
          onConfirm={() => {
            if (!change.isPending) change.mutate(action);
          }}
        />
      )}
    </SidePanel>
  );
}
