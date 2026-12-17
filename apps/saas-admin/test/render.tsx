import { ENTITLEMENT_SNAPSHOT } from "./entitlements-fixture.js";
import type { SellerTaxPolicy } from "@markiro/platform-contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import type { ReactNode } from "react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { vi } from "vitest";

import { platformCapabilitiesForRole } from "@markiro/platform-contracts";
import { ThemeProvider } from "@markiro/ui";

import { appRoutes } from "../src/app.js";
import type { PlatformPrincipal } from "../src/auth/PlatformAuthBoundary.js";
import {
  AuthClientProvider,
  type AuthActionResult,
  type AuthClientLike,
  type PlatformSessionData,
} from "../src/auth/client.js";
import type { CatalogVersionDto, OfflineGrantPolicyDto } from "../src/pages/catalog/api.js";

export interface MutableAuthState {
  session: PlatformSessionData | null;
  sessionPending: boolean;
  sessionError: unknown;
  signInResult: AuthActionResult<{ twoFactorRedirect?: boolean }>;
  enrollment: { totpURI: string; backupCodes: string[] };
  verifyTotpResult: AuthActionResult<unknown> | null;
}

export function authState(overrides: Partial<MutableAuthState> = {}): MutableAuthState {
  return {
    session: null,
    sessionPending: false,
    sessionError: null,
    signInResult: { data: {}, error: null },
    enrollment: {
      totpURI: "otpauth://totp/Markiro%20Platform:user@example.invalid?secret=not-persisted",
      backupCodes: ["alpha-one", "bravo-two"],
    },
    verifyTotpResult: null,
    ...overrides,
  };
}

export function readySession(twoFactorEnabled = true): PlatformSessionData {
  return {
    session: { id: "session-1" },
    user: {
      id: "user-1",
      email: "operator@example.invalid",
      name: "Operator",
      twoFactorEnabled,
    },
  };
}

export function fakeAuthClient(
  state: MutableAuthState,
  { onSignOut }: { onSignOut?: () => void } = {},
): AuthClientLike {
  return {
    useSession: () => ({
      data: state.session,
      isPending: state.sessionPending,
      error: state.sessionError,
    }),
    signIn: {
      email: async () => state.signInResult,
    },
    signOut: async () => {
      onSignOut?.();
      return { data: { success: true }, error: null };
    },
    revokeOtherSessions: async () => ({ data: { status: true }, error: null }),
    twoFactor: {
      enable: async () => ({ data: state.enrollment, error: null }),
      verifyTotp: async () => {
        if (state.verifyTotpResult) return state.verifyTotpResult;
        state.session = readySession(true);
        return { data: { token: "not-rendered" }, error: null };
      },
      verifyBackupCode: async () => {
        state.session = readySession(true);
        return { data: { user: state.session.user }, error: null };
      },
      disable: async () => {
        state.session = readySession(false);
        return { data: { status: true }, error: null };
      },
    },
  };
}

export function renderSaasApp({
  initialEntry = "/catalog",
  state = authState({ session: readySession() }),
  client = fakeAuthClient(state),
  extra,
}: {
  initialEntry?: string | { pathname: string; state?: unknown };
  state?: MutableAuthState;
  client?: AuthClientLike;
  extra?: ReactNode;
} = {}): RenderResult & {
  state: MutableAuthState;
  queryClient: QueryClient;
  router: ReturnType<typeof createMemoryRouter>;
} {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter(appRoutes, { initialEntries: [initialEntry] });
  return {
    state,
    queryClient,
    router,
    ...render(
      <ThemeProvider defaultTheme="light">
        <QueryClientProvider client={queryClient}>
          <AuthClientProvider client={client}>
            <RouterProvider router={router} />
            {extra}
          </AuthClientProvider>
        </QueryClientProvider>
      </ThemeProvider>,
    ),
  };
}

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  const normalizedBody =
    status >= 400 &&
    body !== null &&
    typeof body === "object" &&
    "code" in body &&
    typeof body.code === "string"
      ? {
          message: "Platform request failed",
          requestId: "11111111-1111-4111-8111-111111111111",
          ...body,
        }
      : body;
  return new Response(JSON.stringify(normalizedBody), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

// Derived from the role map rather than listed: platformPrincipalSchema
// requires the capability list to match its role exactly, so a hard-coded
// array turns every future capability into a suite-wide failure.
export const ACCOUNTANT_ME = {
  userId: "user-1",
  role: "accountant",
  capabilities: [...platformCapabilitiesForRole.accountant],
  twoFactorReady: true,
} satisfies PlatformPrincipal;

export const SUPPORT_ME = {
  userId: "user-1",
  role: "support",
  capabilities: [...platformCapabilitiesForRole.support],
  twoFactorReady: true,
} satisfies PlatformPrincipal;

export const PLATFORM_ADMIN_ME = {
  userId: "user-1",
  role: "platform_admin",
  capabilities: [...platformCapabilitiesForRole.platform_admin],
  twoFactorReady: true,
} satisfies PlatformPrincipal;

export const DRAFT_PLAN = {
  id: "11111111-1111-4111-8111-111111111111",
  catalogItemId: "21111111-1111-4111-8111-111111111111",
  catalogItemCode: "plan-basic",
  offlineAvailable: false,
  documentNameRu: null,
  documentNameEn: null,
  subject: null,
  sellerPolicyRevision: null,
  lifecyclePolicyId: "91111111-1111-4111-8111-111111111111",
  kind: "plan",
  version: 2,
  status: "draft",
  nameRu: "Базовый",
  nameEn: "Basic",
  descriptionRu: "Для одной площадки",
  descriptionEn: "For one site",
  unit: "month",
  billingMode: "recurring",
  billingPeriod: "month",
  unitPrice: "15000.00",
  vatRateBps: 2000,
  vatIncluded: true,
  publishedAt: null,
  publishedByPlatformUserId: null,
  plan: {
    maxLines: 2,
    maxStations: 3,
    maxKiosks: 1,
    maxCabinetUsers: 5,
    labelEditorEnabled: true,
    publicApiEnabled: false,
    palletsEnabled: false,
    chzIntegrationEnabled: false,
    inventoryEnabled: false,
    commerceMlEnabled: false,
    handheldEnabled: false,
    customLogoEnabled: false,
    demoDurationDays: 14,
  },
} satisfies CatalogVersionDto;

export const PUBLISHED_PLAN = {
  ...DRAFT_PLAN,
  id: "31111111-1111-4111-8111-111111111111",
  version: 1,
  status: "published",
  publishedAt: "2026-08-09T08:00:00.000Z",
  publishedByPlatformUserId: "user-2",
} satisfies CatalogVersionDto;

export const ADDON = {
  id: "41111111-1111-4111-8111-111111111111",
  catalogItemId: "51111111-1111-4111-8111-111111111111",
  catalogItemCode: "addon-station",
  offlineAvailable: false,
  documentNameRu: null,
  documentNameEn: null,
  subject: null,
  sellerPolicyRevision: null,
  lifecyclePolicyId: "91111111-1111-4111-8111-111111111111",
  kind: "addon",
  version: 1,
  status: "published",
  nameRu: "Дополнительная станция",
  nameEn: "Extra station",
  descriptionRu: null,
  descriptionEn: null,
  unit: "station",
  billingMode: "recurring",
  billingPeriod: "month",
  unitPrice: "2500.00",
  vatRateBps: 2000,
  vatIncluded: true,
  publishedAt: "2026-08-09T08:00:00.000Z",
  publishedByPlatformUserId: "user-2",
  addon: { effects: [{ key: "stations", quotaIncrement: 1 }] },
} satisfies CatalogVersionDto;

export const SERVICE = {
  id: "61111111-1111-4111-8111-111111111111",
  catalogItemId: "71111111-1111-4111-8111-111111111111",
  catalogItemCode: "service-implementation",
  offlineAvailable: false,
  documentNameRu: null,
  documentNameEn: null,
  subject: null,
  sellerPolicyRevision: null,
  lifecyclePolicyId: "91111111-1111-4111-8111-111111111111",
  kind: "service",
  version: 1,
  status: "published",
  nameRu: "Внедрение",
  nameEn: "Implementation",
  descriptionRu: null,
  descriptionEn: null,
  unit: "project",
  billingMode: "one_time",
  billingPeriod: null,
  unitPrice: "50000.00",
  vatRateBps: 2000,
  vatIncluded: true,
  publishedAt: "2026-08-09T08:00:00.000Z",
  publishedByPlatformUserId: "user-2",
  service: {},
} satisfies CatalogVersionDto;

interface CatalogPatchCall {
  method: "PATCH";
  path: string;
  body: unknown;
}

interface CatalogCreateCall {
  itemCode: string;
  body: unknown;
}

interface CatalogFailureResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

type CatalogResponse = number | CatalogFailureResponse;

function catalogFailureResponse(response: CatalogResponse, code: string): Response {
  return typeof response === "number"
    ? jsonResponse(response, { code })
    : jsonResponse(response.status, response.body, response.headers ?? {});
}

export function installCatalogApi({
  me = ACCOUNTANT_ME,
  items = [DRAFT_PLAN, PUBLISHED_PLAN, ADDON, SERVICE],
  defaultDemoId = null,
  saveStatuses = [],
  defaultStatuses = [],
  createResponses = [],
  archiveStatuses = [],
  catalogStatus = 200,
  stalePublishPrice,
  stalePublishPeriod,
  lifecyclePolicies = [
    { id: "91111111-1111-4111-8111-111111111111", policyKey: "test-fixture-policy", version: 1 },
  ],
  offlinePolicies = [],
  offlineAvailability = { status: 200, holders: 0 },
  taxPolicy = {
    kind: "vat",
    regime: "other",
    allowedRatesBps: [0, 2000, 2200, 1234],
    defaultRateBps: 2200,
    defaultIncluded: true,
  },
}: {
  me?: PlatformPrincipal;
  items?: CatalogVersionDto[];
  defaultDemoId?: string | null;
  saveStatuses?: CatalogResponse[];
  defaultStatuses?: CatalogResponse[];
  createResponses?: CatalogResponse[];
  archiveStatuses?: number[];
  catalogStatus?: number;
  stalePublishPrice?: string;
  stalePublishPeriod?: "month" | "year";
  lifecyclePolicies?: { id: string; policyKey: string; version: number }[];
  offlinePolicies?: OfflineGrantPolicyDto[];
  offlineAvailability?: { status: 200; holders: number } | { status: number; code: string };
  taxPolicy?: SellerTaxPolicy | null;
} = {}) {
  let catalog: CatalogVersionDto[] = items.map((item) => structuredClone(item));
  let demoId = defaultDemoId;
  const patchCalls: CatalogPatchCall[] = [];
  const createCalls: CatalogCreateCall[] = [];
  let createSequence = 0;
  let reviewRevision = "2026-09-10T10:00:00.000Z";
  const offlinePolicyCalls: Array<{ path: string; body: unknown }> = [];
  const offlineAvailabilityCalls: Array<{ code: string; body: unknown }> = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, me);
      if (
        url.endsWith("/api/platform/catalog/lifecycle-policies") &&
        (!init.method || init.method === "GET")
      )
        return jsonResponse(200, { items: offlinePolicies });
      if (url.endsWith("/api/platform/catalog/lifecycle-policies") && init.method === "POST") {
        const body = JSON.parse(String(init.body));
        offlinePolicyCalls.push({ path: url, body });
        const created: OfflineGrantPolicyDto = {
          id: "a1111111-1111-4111-8111-111111111111",
          ...body,
          status: "draft",
          payloadHash: "a".repeat(64),
          decisionReference: null,
          approvedAt: null,
          approvedByPlatformUserId: null,
          createdByPlatformUserId: me.userId,
          createdAt: "2026-09-14T00:00:00.000Z",
        };
        offlinePolicies = [created, ...offlinePolicies];
        return jsonResponse(201, created);
      }
      const approvePolicy = url.match(
        /\/api\/platform\/catalog\/lifecycle-policies\/([^/]+)\/approve$/,
      );
      if (approvePolicy && init.method === "POST") {
        const body = JSON.parse(String(init.body));
        offlinePolicyCalls.push({ path: url, body });
        const current = offlinePolicies.find((policy) => policy.id === approvePolicy[1])!;
        const approved: OfflineGrantPolicyDto = {
          ...current,
          status: "approved",
          decisionReference: body.decisionReference,
          approvedAt: "2026-09-14T00:01:00.000Z",
          approvedByPlatformUserId: me.userId,
        };
        offlinePolicies = offlinePolicies.map((policy) =>
          policy.id === approved.id ? approved : policy,
        );
        return jsonResponse(200, approved);
      }
      if (url.endsWith("/api/platform/catalog/items") && (!init.method || init.method === "GET")) {
        if (catalogStatus !== 200) {
          return jsonResponse(catalogStatus, { code: "catalog_unavailable" });
        }
        return jsonResponse(200, { items: catalog });
      }
      if (
        url.endsWith("/api/platform/settings/demo-plan") &&
        (!init.method || init.method === "GET")
      ) {
        return jsonResponse(200, { catalogVersionId: demoId });
      }
      if (url.endsWith("/api/platform/settings/demo-plan") && init.method === "PATCH") {
        const response = defaultStatuses.shift() ?? 200;
        const status = typeof response === "number" ? response : response.status;
        if (status !== 200) {
          return catalogFailureResponse(response, "catalog_version_conflict");
        }
        const body = JSON.parse(String(init.body)) as { catalogVersionId: string };
        demoId = body.catalogVersionId;
        return jsonResponse(200, { catalogVersionId: demoId });
      }
      if (url.endsWith("/catalog/editor-context"))
        return jsonResponse(200, {
          sellerPolicyRevision: 1,
          taxPolicy,
          taxDefaults:
            taxPolicy?.kind === "vat"
              ? { vatRateBps: taxPolicy.defaultRateBps, vatIncluded: taxPolicy.defaultIncluded }
              : taxPolicy
                ? { vatRateBps: null, vatIncluded: false }
                : null,
          canWrite: true,
          lifecyclePolicies,
        });
      if (url.endsWith("/review")) {
        const policyId =
          catalog.find((item) => item.id === url.split("/").at(-2))?.lifecyclePolicyId ?? null;
        return jsonResponse(200, {
          identity: {
            catalogVersionId: url.split("/").at(-2),
            draftUpdatedAt: reviewRevision,
            lifecyclePolicyId: policyId,
            lifecyclePolicyVersion: policyId ? 1 : null,
            lifecyclePolicyHash: policyId ? "a".repeat(64) : null,
            sellerPolicyRevision: 1,
          },
          errors: [],
        });
      }
      const createMatch = url.match(/\/api\/platform\/catalog\/items\/([^/]+)\/versions$/);
      if (createMatch && init.method === "POST") {
        const response = createResponses.shift() ?? 201;
        const status = typeof response === "number" ? response : response.status;
        if (status !== 201) return catalogFailureResponse(response, "catalog_item_conflict");
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        createCalls.push({ itemCode: createMatch[1]!, body: structuredClone(body) });
        const source = catalog.find((item) => item.catalogItemCode === createMatch[1]);
        const nextVersion =
          Math.max(
            0,
            ...catalog
              .filter((item) => item.catalogItemCode === createMatch[1])
              .map((item) => item.version),
          ) + 1;
        createSequence += 1;
        const created = {
          ...structuredClone(source ?? DRAFT_PLAN),
          ...body,
          id: `71111111-1111-4111-8111-${String(createSequence).padStart(12, "0")}`,
          catalogItemId: source?.catalogItemId ?? "81111111-1111-4111-8111-111111111111",
          catalogItemCode: createMatch[1],
          kind: body.plan ? "plan" : body.addon ? "addon" : "service",
          version: nextVersion,
          status: "draft",
          publishedAt: null,
          publishedByPlatformUserId: null,
        } as CatalogVersionDto;
        catalog = [...catalog, created];
        return jsonResponse(201, created);
      }
      const offlineMatch = url.match(
        /\/api\/platform\/catalog\/items\/([^/]+)\/offline-availability$/,
      );
      if (offlineMatch && init.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as {
          offlineAvailable: boolean;
          reason: string;
        };
        offlineAvailabilityCalls.push({ code: offlineMatch[1]!, body: structuredClone(body) });
        if (offlineAvailability.status !== 200) {
          return jsonResponse(offlineAvailability.status, {
            code: "code" in offlineAvailability ? offlineAvailability.code : "unexpected",
          });
        }
        const target = catalog.find((item) => item.catalogItemCode === offlineMatch[1]);
        catalog = catalog.map((item) =>
          item.catalogItemCode === offlineMatch[1]
            ? { ...item, offlineAvailable: body.offlineAvailable }
            : item,
        );
        return jsonResponse(200, {
          catalogItemId: target?.catalogItemId ?? "",
          catalogItemCode: offlineMatch[1],
          kind: target?.kind === "addon" ? "addon" : "plan",
          offlineAvailable: body.offlineAvailable,
          changed: target?.offlineAvailable !== body.offlineAvailable,
          offlineTenantHolders: "holders" in offlineAvailability ? offlineAvailability.holders : 0,
        });
      }
      const archiveMatch = url.match(/\/api\/platform\/catalog\/items\/([^/]+)\/archive$/);
      if (archiveMatch && init.method === "POST") {
        const status = archiveStatuses.shift() ?? 200;
        if (status !== 200)
          return jsonResponse(status, { code: "catalog_item_versions_not_retired" });
        catalog = catalog.filter((item) => item.catalogItemCode !== archiveMatch[1]);
        return jsonResponse(200, { status: "archived" });
      }
      const match = url.match(
        /\/api\/platform\/catalog\/items\/([^/]+)\/versions\/([^/]+)(\/publish)?$/,
      );
      if (match && !match[3] && (!init.method || init.method === "GET"))
        return jsonResponse(
          200,
          catalog.find((item) => item.id === match[2]),
        );
      if (match?.[3] === "/publish" && init.method === "POST") {
        if (stalePublishPrice) {
          catalog = catalog.map((item) => {
            if (item.id !== match[2]) return item;
            if (item.kind !== "service" && stalePublishPeriod)
              return {
                ...item,
                unitPrice: stalePublishPrice,
                billingPeriod: stalePublishPeriod,
                unit: stalePublishPeriod,
              };
            return { ...item, unitPrice: stalePublishPrice };
          });
          stalePublishPrice = undefined;
          reviewRevision = "2026-09-10T11:00:00.000Z";
          return jsonResponse(409, { code: "commercial_review_stale" });
        }
        catalog = catalog.map((item) =>
          item.id === match[2]
            ? { ...item, status: "published", publishedAt: "2026-08-09T09:00:00.000Z" }
            : item,
        );
        return jsonResponse(
          200,
          catalog.find((item) => item.id === match[2]),
        );
      }
      if (match && init.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patchCalls.push({ method: "PATCH", path: url, body });
        const response = saveStatuses.shift() ?? 200;
        const status = typeof response === "number" ? response : response.status;
        if (status !== 200) {
          return catalogFailureResponse(response, "catalog_version_conflict");
        }
        catalog = catalog.map((item) => (item.id === match[2] ? { ...item, ...body } : item));
        return jsonResponse(
          200,
          catalog.find((item) => item.id === match[2]),
        );
      }
      throw new Error(`Unexpected request: ${init.method ?? "GET"} ${url}`);
    }),
  );

  return {
    items: () => catalog,
    defaultDemoId: () => demoId,
    patchCalls: () => structuredClone(patchCalls),
    createCalls: () => structuredClone(createCalls),
    offlinePolicyCalls: () => structuredClone(offlinePolicyCalls),
    offlineAvailabilityCalls: () => structuredClone(offlineAvailabilityCalls),
  };
}

export const TENANT_ID = "81111111-1111-4111-8111-111111111111";

const SCHEDULED_PLAN = {
  ...structuredClone(PUBLISHED_PLAN),
  id: "91111111-1111-4111-8111-111111111111",
  catalogItemId: "a1111111-1111-4111-8111-111111111111",
  catalogItemCode: "plan-production",
  offlineAvailable: false,
  documentNameRu: null,
  documentNameEn: null,
  subject: null,
  sellerPolicyRevision: null,
  lifecyclePolicyId: "91111111-1111-4111-8111-111111111111",
  version: 3,
  nameRu: "Производственный",
  nameEn: "Production",
  unitPrice: "45000.00",
  plan: {
    maxLines: 10,
    maxStations: 12,
    maxKiosks: 4,
    maxCabinetUsers: 20,
    labelEditorEnabled: true,
    publicApiEnabled: true,
    palletsEnabled: true,
    chzIntegrationEnabled: false,
    inventoryEnabled: false,
    commerceMlEnabled: false,
    handheldEnabled: false,
    customLogoEnabled: false,
    demoDurationDays: null,
  },
} satisfies CatalogVersionDto;

const TEST_SUBSCRIPTION_TRANSITION_AT = new Date(
  Date.now() + 30 * 24 * 60 * 60 * 1_000,
).toISOString();

export const TENANT_LIST_ITEM = {
  id: TENANT_ID,
  name: "Первый завод",
  slug: "first-factory",
  createdAt: "2026-08-09T08:00:00.000Z",
  cabinetAccess: "enabled",
  subscriptionStatus: "trial",
  subscription: {
    id: "b1111111-1111-4111-8111-111111111111",
    status: "trial",
    startsAt: "2026-08-08T08:00:00.000Z",
    endsAt: TEST_SUBSCRIPTION_TRANSITION_AT,
    planVersion: {
      id: PUBLISHED_PLAN.id,
      version: 1,
      nameRu: "Базовый",
      nameEn: "Basic",
      unitPrice: "15000.00",
    },
  },
};

export const TENANT_DETAIL = {
  tenant: {
    id: TENANT_ID,
    name: "Первый завод",
    slug: "first-factory",
    createdAt: "2026-08-09T08:00:00.000Z",
    cabinetAccess: "enabled",
  },
  subscriptionStatus: "trial",
  ownerActivation: {
    ownerUserId: "owner-user-1",
    ownerEmail: "owner@example.com",
    emailVerified: true,
    deliveryId: "c1111111-1111-4111-8111-111111111111",
    status: "sent",
    createdAt: "2026-08-09T08:00:00.000Z",
    updatedAt: "2026-08-09T08:01:00.000Z",
    terminalAt: "2026-08-09T08:01:00.000Z",
  },
  currentSubscription: {
    commercialPeriod: null,
    id: "b1111111-1111-4111-8111-111111111111",
    tenantId: TENANT_ID,
    planVersionId: PUBLISHED_PLAN.id,
    status: "trial",
    startsAt: "2026-08-08T08:00:00.000Z",
    endsAt: TEST_SUBSCRIPTION_TRANSITION_AT,
    source: "demo",
    createdByPlatformUserId: null,
    createdAt: "2026-08-09T08:00:00.000Z",
    updatedAt: "2026-08-10T08:00:00.000Z",
    planVersion: {
      id: PUBLISHED_PLAN.id,
      catalogItemId: PUBLISHED_PLAN.catalogItemId,
      catalogItemCode: "plan-basic",
      documentNameRu: null,
      documentNameEn: null,
      subject: null,
      sellerPolicyRevision: null,
      lifecyclePolicyId: "91111111-1111-4111-8111-111111111111",
      kind: "plan",
      version: 1,
      status: "published",
      nameRu: "Базовый",
      nameEn: "Basic",
      unit: "month",
      billingMode: "recurring",
      billingPeriod: "month",
      unitPrice: "15000.00",
      vatRateBps: 2000,
      vatIncluded: true,
      entitlements: {
        maxLines: 2,
        maxStations: 3,
        maxKiosks: 1,
        maxCabinetUsers: 5,
        labelEditorEnabled: true,
        publicApiEnabled: false,
        palletsEnabled: false,
        chzIntegrationEnabled: false,
        inventoryEnabled: false,
        commerceMlEnabled: false,
        handheldEnabled: false,
        customLogoEnabled: false,
        demoDurationDays: 14,
      },
    },
  },
  scheduledSubscription: {
    commercialPeriod: null,
    id: "d1111111-1111-4111-8111-111111111111",
    tenantId: TENANT_ID,
    planVersionId: SCHEDULED_PLAN.id,
    status: "scheduled",
    startsAt: TEST_SUBSCRIPTION_TRANSITION_AT,
    endsAt: null,
    source: "manual",
    createdByPlatformUserId: "user-1",
    createdAt: "2026-08-11T08:00:00.000Z",
    updatedAt: "2026-08-11T08:00:00.000Z",
    planVersion: {
      id: SCHEDULED_PLAN.id,
      catalogItemId: SCHEDULED_PLAN.catalogItemId,
      catalogItemCode: "plan-production",
      documentNameRu: null,
      documentNameEn: null,
      subject: null,
      sellerPolicyRevision: null,
      lifecyclePolicyId: "91111111-1111-4111-8111-111111111111",
      kind: "plan",
      version: 3,
      status: "published",
      nameRu: "Производственный",
      nameEn: "Production",
      unit: "month",
      billingMode: "recurring",
      billingPeriod: "month",
      unitPrice: "45000.00",
      vatRateBps: 2000,
      vatIncluded: true,
      entitlements: {
        maxLines: 10,
        maxStations: 12,
        maxKiosks: 4,
        maxCabinetUsers: 20,
        labelEditorEnabled: true,
        publicApiEnabled: true,
        palletsEnabled: true,
        chzIntegrationEnabled: false,
        inventoryEnabled: false,
        commerceMlEnabled: false,
        handheldEnabled: false,
        customLogoEnabled: false,
        demoDurationDays: null,
      },
    },
  },
  activeAddons: [
    {
      id: "e1111111-1111-4111-8111-111111111111",
      commercialPeriod: null,
      subscriptionId: "b1111111-1111-4111-8111-111111111111",
      addonVersionId: ADDON.id,
      quantity: 1,
      startsAt: "2026-08-11T08:00:00.000Z",
      endsAt: TEST_SUBSCRIPTION_TRANSITION_AT,
      status: "active",
      source: "manual",
      addonVersion: {
        id: ADDON.id,
        catalogItemId: ADDON.catalogItemId,
        catalogItemCode: "addon-station",
        documentNameRu: null,
        documentNameEn: null,
        subject: null,
        sellerPolicyRevision: null,
        lifecyclePolicyId: "91111111-1111-4111-8111-111111111111",
        kind: "addon",
        version: 1,
        status: "published",
        nameRu: "Дополнительная станция",
        nameEn: "Extra station",
        unit: "station",
        billingMode: "recurring",
        billingPeriod: "month",
        unitPrice: "2500.00",
        vatRateBps: 2000,
        vatIncluded: true,
        effects: [{ entitlementKey: "stations", quotaIncrement: 1, featureEnabled: false }],
      },
    },
  ],
  scheduledAddons: [
    {
      id: "f1111111-1111-4111-8111-111111111111",
      commercialPeriod: null,
      subscriptionId: "d1111111-1111-4111-8111-111111111111",
      addonVersionId: ADDON.id,
      quantity: 2,
      startsAt: TEST_SUBSCRIPTION_TRANSITION_AT,
      endsAt: null,
      status: "scheduled",
      source: "manual",
      addonVersion: {
        id: ADDON.id,
        catalogItemId: ADDON.catalogItemId,
        catalogItemCode: "addon-station",
        documentNameRu: null,
        documentNameEn: null,
        subject: null,
        sellerPolicyRevision: null,
        lifecyclePolicyId: "91111111-1111-4111-8111-111111111111",
        kind: "addon",
        version: 1,
        status: "published",
        nameRu: "Дополнительная станция",
        nameEn: "Extra station",
        unit: "station",
        billingMode: "recurring",
        billingPeriod: "month",
        unitPrice: "2500.00",
        vatRateBps: 2000,
        vatIncluded: true,
        effects: [{ entitlementKey: "stations", quotaIncrement: 1, featureEnabled: false }],
      },
    },
  ],
  usage: { cabinetUsers: 5, kiosks: 1, lines: 3, stations: 5 },
  events: [
    {
      id: "12111111-1111-4111-8111-111111111111",
      subscriptionId: "d1111111-1111-4111-8111-111111111111",
      eventKind: "plan.scheduled",
      effectiveAt: TEST_SUBSCRIPTION_TRANSITION_AT,
      source: "platform_manual",
      reason: "Согласованный переход",
      before: { status: "trial" },
      after: { status: "scheduled" },
      createdAt: "2026-08-11T08:00:00.000Z",
    },
    {
      id: "13111111-1111-4111-8111-111111111111",
      subscriptionId: "b1111111-1111-4111-8111-111111111111",
      eventKind: "demo.activated",
      effectiveAt: "2026-08-10T08:00:00.000Z",
      source: "tenant_owner_activation",
      reason: null,
      before: { status: "pending_activation" },
      after: { status: "trial" },
      createdAt: "2026-08-10T08:00:00.000Z",
    },
  ],
};

interface TenantMutationCall {
  method: string;
  path: string;
  body: unknown;
}

export function installTenantApi({
  me = PLATFORM_ADMIN_ME,
  items = [TENANT_LIST_ITEM],
  detail = TENANT_DETAIL,
  listStatus = 200,
  total = items.length,
  createResponses = [],
  renewResponses = [],
  grantResponses = [],
  assignmentResponses = [],
  detailResponses = [],
  catalogResponse = { items: [PUBLISHED_PLAN, SCHEDULED_PLAN, ADDON] },
  billingProfile = null,
  bankAccounts = [],
  dadataStatus = "unconfigured",
  dadataResponseStatus = 200,
  renewHandler,
  devicePool = {
    tenantId: TENANT_ID,
    usage: 2,
    limit: 3,
    canCancelReservations: true,
    integrity: "ready",
    devices: [
      {
        deviceId: "16111111-1111-4111-8111-111111111111",
        name: "Линия розлива",
        kind: "station",
        assignmentId: "17111111-1111-4111-8111-111111111111",
        revision: 1,
        state: "assigned",
        releaseReason: null,
        slotOccupied: true,
        canCancel: false,
        blockedReason: "already_paired",
        connectionStatus: "online",
        pairedAt: "2026-08-10T08:00:00.000Z",
        lastSeenAt: "2026-08-12T08:00:00.000Z",
      },
      {
        deviceId: "18111111-1111-4111-8111-111111111111",
        name: "ТСД склада",
        kind: "handheld",
        assignmentId: "19111111-1111-4111-8111-111111111111",
        revision: 1,
        state: "reserved",
        releaseReason: null,
        slotOccupied: true,
        canCancel: true,
        blockedReason: null,
        connectionStatus: "awaiting_pairing",
        pairedAt: null,
        lastSeenAt: null,
      },
    ],
  },
}: {
  me?: PlatformPrincipal;
  items?: Array<Record<string, unknown>>;
  detail?: Record<string, unknown>;
  listStatus?: number;
  total?: number;
  createResponses?: Array<{ status: number; code?: string }>;
  renewResponses?: Array<{ status: number; code?: string }>;
  grantResponses?: Array<{ status: number; code?: string; body?: unknown }>;
  assignmentResponses?: Array<{ status: number; code?: string }>;
  detailResponses?: Array<Record<string, unknown>>;
  catalogResponse?: unknown;
  billingProfile?: unknown;
  bankAccounts?: unknown[];
  dadataStatus?: "ready" | "unconfigured" | "unavailable" | "no_results";
  dadataResponseStatus?: number;
  renewHandler?: () => Promise<Response>;
  devicePool?: unknown;
} = {}) {
  const mutationCalls: TenantMutationCall[] = [];
  let detailRequestCount = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? "GET";
      if (url.endsWith("/entitlements"))
        return jsonResponse(200, {
          snapshot: ENTITLEMENT_SNAPSHOT,
          detailsVisible: false,
          sourceDetails: [],
        });
      if (url.endsWith(`/api/platform/tenants/${TENANT_ID}/device-licensing`) && method === "GET")
        return jsonResponse(200, devicePool);
      if (
        url.endsWith(`/api/platform/tenants/${TENANT_ID}/device-licensing/replacements`) &&
        method === "GET"
      )
        return jsonResponse(200, { canPrepare: true, items: [] });
      if (
        url.endsWith(`/api/platform/tenants/${TENANT_ID}/device-licensing/retention`) &&
        method === "GET"
      )
        return jsonResponse(200, {
          canSelect: false,
          observation: null,
          selections: [],
          currentShadow: { awaitingSelection: false, affectedDeviceIds: [], enforced: false },
        });
      if (url.endsWith(`/api/platform/tenants/${TENANT_ID}/standalone-sites`) && method === "GET")
        return jsonResponse(200, {
          tenantId: TENANT_ID,
          signingConfigured: true,
          issuanceSource: "subscription",
          sites: [],
        });
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, me);
      if (url.includes("/api/platform/tenants?") && method === "GET") {
        return listStatus === 200
          ? jsonResponse(200, { items, page: 1, limit: 50, total })
          : jsonResponse(listStatus, { code: "tenant_list_unavailable" });
      }
      if (url.endsWith("/api/platform/tenants") && method === "POST") {
        const body = JSON.parse(String(init.body));
        mutationCalls.push({ method, path: url, body });
        const response = createResponses.shift() ?? { status: 201 };
        if (response.status !== 201) {
          return jsonResponse(response.status, { code: response.code ?? "tenant_conflict" });
        }
        return jsonResponse(
          201,
          body.cabinetAccess === "none"
            ? { tenantId: TENANT_ID, userId: null, memberId: null, deliveryId: null }
            : {
                tenantId: TENANT_ID,
                userId: "owner-user-1",
                memberId: "member-1",
                deliveryId: "c1111111-1111-4111-8111-111111111111",
              },
        );
      }
      if (url.endsWith(`/api/platform/tenants/${TENANT_ID}/cabinet-access`) && method === "POST") {
        mutationCalls.push({ method, path: url, body: JSON.parse(String(init.body)) });
        const response = grantResponses.shift() ?? { status: 201 };
        return response.status === 201
          ? jsonResponse(
              201,
              response.body ?? {
                tenantId: TENANT_ID,
                userId: "owner-user-1",
                memberId: "member-1",
                deliveryId: "c1111111-1111-4111-8111-111111111111",
                offlineAssignments: { plans: 0, addons: 0 },
                demoCreated: true,
              },
            )
          : jsonResponse(response.status, {
              code: response.code ?? "cabinet_access_already_enabled",
            });
      }
      if (url.endsWith(`/api/platform/tenants/${TENANT_ID}`) && method === "GET") {
        const response = detailResponses[detailRequestCount] ?? detail;
        detailRequestCount += 1;
        return jsonResponse(200, response);
      }
      if (url.endsWith(`/api/platform/billing/tenants/${TENANT_ID}/profile`) && method === "GET") {
        return jsonResponse(200, billingProfile);
      }
      if (url.endsWith(`/api/platform/billing/tenants/${TENANT_ID}/accounts`) && method === "GET") {
        return jsonResponse(200, bankAccounts);
      }
      if (url.endsWith("/api/platform/suggestions/status") && method === "GET") {
        return dadataResponseStatus === 200
          ? jsonResponse(200, { status: dadataStatus })
          : jsonResponse(dadataResponseStatus, { code: "dadata_unavailable" });
      }
      if (
        url.endsWith(`/api/platform/tenants/${TENANT_ID}/owner-activation/renew`) &&
        method === "POST"
      ) {
        mutationCalls.push({ method, path: url, body: JSON.parse(String(init.body)) });
        if (renewHandler) return renewHandler();
        const response = renewResponses.shift() ?? { status: 200 };
        return response.status === 200
          ? jsonResponse(200, { deliveryId: "14111111-1111-4111-8111-111111111111" })
          : jsonResponse(response.status, {
              code: response.code ?? "activation_delivery_sending",
            });
      }
      if (
        (url.endsWith(`/api/platform/tenants/${TENANT_ID}/subscription/plan`) ||
          url.endsWith(`/api/platform/tenants/${TENANT_ID}/subscription/addons`)) &&
        method === "POST"
      ) {
        const body = JSON.parse(String(init.body));
        mutationCalls.push({ method, path: url, body });
        const response = assignmentResponses.shift() ?? { status: 201 };
        if (response.status !== 201) {
          return jsonResponse(response.status, {
            code: response.code ?? "subscription_schedule_exists",
          });
        }
        const startsAt =
          body.activationPolicy === "after_current"
            ? TEST_SUBSCRIPTION_TRANSITION_AT
            : "2026-08-12T08:00:00.000Z";
        if (url.endsWith("/subscription/plan")) {
          return jsonResponse(201, {
            id: "15111111-1111-4111-8111-111111111111",
            tenantId: TENANT_ID,
            planVersionId: body.catalogVersionId,
            status: body.activationPolicy === "after_current" ? "scheduled" : "active",
            startsAt,
            endsAt: body.endsAt ?? null,
            source: "manual",
          });
        }
        return jsonResponse(201, {
          id: "15111111-1111-4111-8111-111111111111",
          tenantId: TENANT_ID,
          commercialPeriod: null,
          subscriptionId:
            body.activationPolicy === "after_current"
              ? "d1111111-1111-4111-8111-111111111111"
              : "b1111111-1111-4111-8111-111111111111",
          addonVersionId: body.catalogVersionId,
          quantity: body.quantity,
          startsAt,
          endsAt: body.endsAt ?? null,
          status: body.activationPolicy === "after_current" ? "scheduled" : "active",
          source: "manual",
        });
      }
      if (url.endsWith("/api/platform/catalog/items") && method === "GET") {
        return jsonResponse(200, catalogResponse, {
          "x-request-id": "11111111-1111-4111-8111-111111111111",
          "x-markiro-release-sha": "test-release-sha",
        });
      }
      if (url.endsWith("/api/platform/settings/demo-plan") && method === "GET") {
        return jsonResponse(200, { catalogVersionId: PUBLISHED_PLAN.id });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }),
  );
  return {
    mutationCalls: () => structuredClone(mutationCalls),
    detailRequestCount: () => detailRequestCount,
  };
}
