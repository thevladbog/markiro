import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  platformRoleSchema,
  platformTeamContracts,
  platformTeamStatusSchema,
} from "@markiro/platform-contracts";
import { Alert, Button, Input, SectionHeader, Select, SidePanel } from "@markiro/ui";

import { ApiRequestError } from "../../api/client.js";
import { usePlatformPrincipal } from "../../auth/PlatformAuthBoundary.js";
import { PanelState } from "../../components/PanelState.js";
import { useNavigationGuard } from "../../layout/NavigationGuard.js";
import { Registry, useRegistry } from "../commerce/Registry.js";
import {
  invitePlatformUser,
  listPlatformTeam,
  type PlatformRole,
  type PlatformUser,
} from "./api.js";
import { TeamMemberPanel, MemberStatus } from "./TeamMemberPanel.js";
import "./team.css";

export function TeamPage() {
  const principal = usePlatformPrincipal();
  const { t } = useTranslation();
  const canManage = principal.capabilities.includes("platformTeam.write");
  const team = useQuery({
    queryKey: ["platform", "team", principal.userId],
    queryFn: listPlatformTeam,
    enabled: canManage,
  });
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState("");
  return (
    <section className="registry-page team-page">
      <SectionHeader
        title={t("team.title")}
        description={t("team.description")}
        actions={
          canManage &&
          team.isSuccess && (
            <Button
              onClick={() => {
                setNotice("");
                setInviting(true);
              }}
            >
              {t("team.inviteTitle")}
            </Button>
          )
        }
      />
      {!canManage ? (
        <Alert tone="warn">{t("team.noAccess")}</Alert>
      ) : (
        <>
          {notice && <Alert tone="ok">{notice}</Alert>}
          <PanelState
            loading={team.isPending}
            loadingText={t("team.loading")}
            empty={false}
            error={team.error}
            onRetry={() => void team.refetch()}
          >
            <Roster users={team.data ?? []} currentId={principal.userId} />
          </PanelState>
          {inviting && (
            <Invitation
              onClose={() => setInviting(false)}
              onInvited={(email) => {
                setNotice(t("team.queued", { email }));
                setInviting(false);
              }}
            />
          )}
        </>
      )}
    </section>
  );
}

function Roster({ users, currentId }: { users: PlatformUser[]; currentId: string }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [role, setRole] = useState("");
  const [status, setStatus] = useState("");
  const query = search.trim().toLowerCase();
  const page = useRegistry(
    users.filter(
      (user) =>
        (!role || user.role === role) &&
        (!status || user.status === status) &&
        (!query || [user.name, user.email].some((value) => value.toLowerCase().includes(query))),
    ),
  );
  const member = users.find((user) => user.id === selected);
  const reset = () => {
    setSearch("");
    setRole("");
    setStatus("");
    page.setIndex(0);
  };
  const filtered = Boolean(search || role || status);

  return (
    <>
      <div className="registry-filters" role="group" aria-label={t("team.registryTitle")}>
        <Input
          type="search"
          label={t("team.search")}
          placeholder={t("team.searchHint")}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            page.setIndex(0);
          }}
        />
        <Select
          label={t("team.role")}
          value={role}
          onValueChange={(value) => {
            setRole(value);
            page.setIndex(0);
          }}
          options={[
            { value: "", label: t("team.allRoles") },
            ...platformRoleSchema.options.map((value) => ({ value, label: t("roles." + value) })),
          ]}
        />
        <Select
          label={t("team.status")}
          value={status}
          onValueChange={(value) => {
            setStatus(value);
            page.setIndex(0);
          }}
          options={[
            { value: "", label: t("team.allStatuses") },
            ...platformTeamStatusSchema.options.map((value) => ({
              value,
              label: t("team.statuses." + value),
            })),
          ]}
        />
      </div>
      <div>
        <header className="team-heading">
          <h2>{t("team.registryTitle")}</h2>
          {filtered && page.total > 0 && (
            <Button variant="ghost" size="compact" onClick={reset}>
              {t("commerce.reset")}
            </Button>
          )}
        </header>
        <Registry
          page={page}
          name={t("team.registryTitle")}
          empty={t("team.empty")}
          reset={filtered ? reset : undefined}
          columns={[
            {
              key: "company",
              title: t("team.operator"),
              render: (user) => (
                <button
                  type="button"
                  className="team-person"
                  aria-haspopup="dialog"
                  onClick={() => setSelected(user.id)}
                >
                  <strong>{user.name}</strong>
                  {user.id === currentId && <span> · {t("team.self")}</span>}
                  {user.name !== user.email && <small>{user.email}</small>}
                </button>
              ),
            },
            {
              key: "role",
              width: "20%",
              title: t("team.role"),
              render: (user) => t("roles." + user.role),
            },
            {
              key: "factor",
              width: "19%",
              title: t("team.factor"),
              render: (user) => (
                <span className="team-factor" data-ready={user.twoFactorReady}>
                  {t(user.twoFactorReady ? "team.enabled" : "team.disabled")}
                </span>
              ),
            },
            {
              key: "status",
              width: 207,
              title: t("team.status"),
              render: (user) => <MemberStatus status={user.status} />,
            },
          ]}
        />
      </div>
      {member && (
        <TeamMemberPanel
          user={member}
          self={currentId === member.id}
          lastAdmin={
            member.id === currentId &&
            !users.some(
              (user) =>
                user.id !== member.id && user.role === "platform_admin" && user.status === "active",
            )
          }
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}

function Invitation({
  onClose,
  onInvited,
}: {
  onClose: () => void;
  onInvited: (email: string) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<PlatformRole>("support");
  const [invalid, setInvalid] = useState(false);
  const invite = useMutation({
    mutationFn: (input: { email: string; role: PlatformRole }) =>
      invitePlatformUser(input.email, input.role),
    onSuccess: async (_, input) => {
      await client.invalidateQueries({ queryKey: ["platform", "team"] });
      onInvited(input.email);
    },
  });
  const guard = useNavigationGuard(Boolean(email) || role !== "support", invite.isPending);
  const close = () => guard.requestProtectedAction(onClose);
  return (
    <SidePanel
      open
      className="team-panel"
      title={t("team.inviteTitle")}
      description={t("team.inviteHint")}
      busy={invite.isPending}
      closeLabel={t("team.close")}
      onClose={close}
    >
      <form
        className="team-editor"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (invite.isPending) return;
          const input = platformTeamContracts.invite.body.safeParse({ email, role });
          setInvalid(!input.success);
          if (input.success) invite.mutate(input.data);
        }}
      >
        <Input
          type="email"
          label={t("team.email")}
          autoComplete="email"
          value={email}
          required
          disabled={invite.isPending}
          onChange={(event) => {
            setEmail(event.target.value);
            setInvalid(false);
            invite.reset();
          }}
          {...(invalid ? { error: t("team.invalidEmail") } : {})}
        />
        <Select
          label={t("team.role")}
          disabled={invite.isPending}
          value={role}
          options={platformRoleSchema.options.map((value) => ({
            value,
            label: t("roles." + value),
          }))}
          onValueChange={setRole}
        />
        {invite.isError && (
          <Alert tone="error">
            {t(
              invite.error instanceof ApiRequestError &&
                invite.error.code === "platform_user_exists"
                ? "team.exists"
                : "team.inviteFailed",
            )}
          </Alert>
        )}
        <div className="team-buttons">
          <Button type="submit" disabled={!email.trim()} loading={invite.isPending}>
            {t("team.invite")}
          </Button>
          <Button variant="ghost" type="button" onClick={close} disabled={invite.isPending}>
            {t("team.cancel")}
          </Button>
        </div>
      </form>
    </SidePanel>
  );
}
