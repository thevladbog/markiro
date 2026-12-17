import { useQuery } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { useTranslation } from "react-i18next";

import { Alert, Button, Spinner } from "@markiro/ui";
import { platformAuthContracts, type PlatformPrincipal } from "@markiro/platform-contracts";

import { ApiRequestError, platformApiFetch } from "../api/client.js";
import { PanelState } from "../components/PanelState.js";
import { AuthFrame } from "../pages/auth/AuthFrame.js";
import { useAuthClient } from "./client.js";
import { isPlatformChallengePending } from "./challenge.js";

export type {
  PlatformCapability,
  PlatformPrincipal,
  PlatformRole,
} from "@markiro/platform-contracts";

const PrincipalContext = createContext<PlatformPrincipal | null>(null);

export function usePlatformPrincipal(): PlatformPrincipal {
  const principal = useContext(PrincipalContext);
  if (!principal) throw new Error("Platform principal is unavailable outside the auth boundary");
  return principal;
}

export function PlatformAuthBoundary() {
  const { t } = useTranslation();
  const auth = useAuthClient();
  const session = auth.useSession();
  const location = useLocation();
  const returnState = { from: location.pathname + location.search + location.hash };
  const principal = useQuery({
    queryKey: ["platform", "me", session.data?.user.id],
    queryFn: () => platformApiFetch("/me", { responseSchema: platformAuthContracts.me.response }),
    enabled: Boolean(session.data && session.data.user.twoFactorEnabled !== false),
    staleTime: 30_000,
  });

  if (session.isPending) {
    return (
      <AuthFrame pending>
        <div className="auth-state__loading">
          <Spinner label={t("auth.boundary.loading")} />
          <span>{t("auth.boundary.loading")}</span>
        </div>
      </AuthFrame>
    );
  }

  if (session.error) {
    return (
      <AuthFrame>
        <Alert title={t("auth.boundary.networkTitle")} tone="error">
          {t("auth.boundary.networkBody")}
        </Alert>
        {session.refetch ? (
          <Button onClick={() => void session.refetch?.()}>{t("panelState.retry")}</Button>
        ) : null}
      </AuthFrame>
    );
  }

  if (!session.data) {
    if (isPlatformChallengePending()) {
      return <Navigate to="/two-factor?mode=challenge" replace state={returnState} />;
    }
    return <Navigate to="/login" replace state={returnState} />;
  }

  if (session.data.user.twoFactorEnabled === false) {
    return <Navigate to="/two-factor?mode=enroll" replace state={returnState} />;
  }

  if (principal.isPending) {
    return (
      <AuthFrame pending>
        <div className="auth-state__loading">
          <Spinner label={t("auth.boundary.accessLoading")} />
          <span>{t("auth.boundary.accessLoading")}</span>
        </div>
      </AuthFrame>
    );
  }

  if (principal.error) {
    const authorizationError =
      principal.error instanceof ApiRequestError && principal.error.kind === "authorization"
        ? principal.error
        : null;
    if (authorizationError?.status === 401) {
      return <Navigate to="/login" replace state={returnState} />;
    }
    if (authorizationError?.status === 403) {
      return (
        <AuthFrame
          title={t("auth.boundary.forbiddenTitle")}
          description={t("auth.boundary.forbiddenBody")}
        >
          <Button onClick={() => void auth.signOut()}>{t("auth.signOut")}</Button>
        </AuthFrame>
      );
    }
    return (
      <AuthFrame>
        <PanelState
          loading={false}
          empty={false}
          error={principal.error}
          onRetry={() => void principal.refetch()}
        >
          {null}
        </PanelState>
      </AuthFrame>
    );
  }

  if (!principal.data?.twoFactorReady) {
    return <Navigate to="/two-factor?mode=enroll" replace state={returnState} />;
  }

  return (
    <PrincipalContext.Provider value={principal.data}>
      <Outlet />
    </PrincipalContext.Provider>
  );
}
