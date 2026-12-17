import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { jsonResponse, PLATFORM_ADMIN_ME, renderSaasApp, SUPPORT_ME } from "./render.js";
import i18n from "../src/i18n/index.js";

const REQUEST_ID = "11111111-1111-4111-8111-111111111121";
const TENANT_ID = "21111111-1111-4111-8111-111111111121";
const OFFER_ID = "31111111-1111-4111-8111-111111111121";
const EVENT_ID = "41111111-1111-4111-8111-111111111121";
const now = "2026-08-28T08:00:00.000Z";

const request = {
  id: REQUEST_ID,
  tenantId: TENANT_ID,
  tenantName: "ООО Северная линия",
  number: "BR-2026-0042",
  type: "renewal",
  status: "under_review",
  description: "Продлить подписку",
  desiredAt: null,
  context: null,
  responsibleSide: "markiro",
  createdAt: now,
  updatedAt: now,
};

const event = {
  id: EVENT_ID,
  tenantId: TENANT_ID,
  requestId: REQUEST_ID,
  kind: "offer_accepted",
  fromStatus: null,
  toStatus: null,
  actorKind: "tenant_user",
  actorUserId: "tenant-user",
  actorPlatformUserId: null,
  message: null,
  metadata: { offerId: OFFER_ID },
  createdAt: now,
};

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("ru");
});

describe("platform billing request operations", () => {
  it("keeps a revoked reader on a non-actionable forbidden surface", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, SUPPORT_ME);
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetch);

    renderSaasApp({ initialEntry: "/billing-requests" });

    expect(
      await screen.findByRole("heading", { name: "Доступ к заявкам ограничен" }),
    ).toBeDefined();
    expect(within(screen.getByRole("main")).queryByRole("button")).toBeNull();
    // The rail's lead badge asks for its own summary; no billing request is made.
    expect(
      fetch.mock.calls
        .map(([input]) => String(input))
        .filter((url) => url !== "/api/platform/leads/summary"),
    ).toEqual(["/api/platform/me"]);
  });

  it("serializes exact filters and renders only server-allowed transitions", async () => {
    const paths: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        paths.push(url);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.includes("/api/platform/billing/requests?")) {
          return jsonResponse(200, {
            items: [{ ...request, allowedTransitions: ["offer_prepared"], latestEvent: event }],
            truncated: false,
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderSaasApp({
      initialEntry: `/billing-requests?tenantId=${TENANT_ID}&status=under_review&type=renewal`,
    });

    expect(await screen.findByText("BR-2026-0042")).toBeDefined();
    expect(paths).toContain(
      `/api/platform/billing/requests?tenantId=${TENANT_ID}&status=under_review&type=renewal`,
    );
  });

  it("searches the loaded requests and restores the filtered register from the detail", async () => {
    const user = userEvent.setup();
    const items = Array.from({ length: 8 }, (_, index) => ({
      ...request,
      id: index === 7 ? REQUEST_ID : REQUEST_ID.slice(0, -2) + (30 + index),
      number: "BR-2026-00" + (35 + index),
      latestEvent: null,
      allowedTransitions: [],
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.includes("/billing/requests?"))
          return jsonResponse(200, { items, truncated: false });
        if (url.endsWith("/billing/requests/" + REQUEST_ID))
          return jsonResponse(200, {
            ...request,
            allowedTransitions: ["offer_prepared"],
            events: [event],
            links: [],
            offerAction: null,
          });
        return jsonResponse(404, {});
      }),
    );
    const app = renderSaasApp({
      initialEntry: "/billing-requests?type=renewal&status=under_review",
    });
    await screen.findByRole("table", { name: "Заявки по биллингу" });
    expect(screen.queryByText(request.number)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Дальше" }));
    expect(screen.getByText(request.number)).toBeDefined();
    await user.type(screen.getByRole("textbox", { name: "Поиск" }), "0042");
    expect(screen.queryByText("BR-2026-0035")).toBeNull();
    await user.click(screen.getByRole("link", { name: request.number }));
    const panel = within(await screen.findByRole("complementary", { name: "Операции с заявкой" }));
    expect(panel.getByRole("button", { name: "Подготовлено предложение" })).toBeDefined();
    expect(screen.getByText("Продлить подписку")).toBeDefined();
    await user.click(screen.getByRole("link", { name: "К реестру заявок" }));
    await screen.findByText(request.number);
    expect(screen.getByRole("textbox", { name: "Поиск" }).getAttribute("value")).toBe("0042");
    expect(app.router.state.location.search).toContain("type=renewal");
    expect(app.router.state.location.search).toContain("status=under_review");
  });

  it("does not discard the tenant constraint when a linked request filter is invalid", async () => {
    const paths: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.includes("/billing/requests")) paths.push(url);
        return jsonResponse(200, { items: [], truncated: false });
      }),
    );
    renderSaasApp({ initialEntry: "/billing-requests?tenantId=" + TENANT_ID + "&status=invalid" });
    expect(await screen.findByText("Проверьте параметры фильтров.")).toBeDefined();
    expect(paths).toEqual([]);
    expect(screen.getByRole("button", { name: "Сбросить фильтры" })).toBeDefined();
  });

  it("renders the operator request registry in English", async () => {
    await i18n.changeLanguage("en");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith("/api/platform/billing/requests")) {
          return jsonResponse(200, { items: [], truncated: false });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderSaasApp({ initialEntry: "/billing-requests" });

    expect(await screen.findByRole("heading", { name: "Billing requests" })).toBeDefined();
    expect(screen.getByRole("form", { name: "Request filters" })).toBeDefined();
  });

  it("renders tenant and linked-object names without exposing internal ids", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}`)) {
          return jsonResponse(200, {
            ...request,
            tenantName: "ООО Северная линия",
            allowedTransitions: [],
            offerAction: null,
            events: [event],
            links: [
              {
                id: "51111111-1111-4111-8111-111111111121",
                tenantId: TENANT_ID,
                requestId: REQUEST_ID,
                type: "offer",
                targetId: OFFER_ID,
                targetLabel: "КП-000042",
                targetHref: `/offers?selected=${OFFER_ID}`,
                createdAt: now,
              },
            ],
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderSaasApp({ initialEntry: `/billing-requests/${REQUEST_ID}` });

    expect(await screen.findByRole("link", { name: "ООО Северная линия" })).toBeDefined();
    expect(screen.getByRole("link", { name: "КП-000042" }).getAttribute("href")).toBe(
      `/offers?selected=${OFFER_ID}`,
    );
    expect(screen.queryByText(TENANT_ID)).toBeNull();
    expect(screen.queryByText(OFFER_ID)).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Комментарий Маркиро" })).getByRole("button", {
        name: "Добавить комментарий",
      }),
    ).toBeDefined();
  });

  it("searches link targets by number and links the selected entity without exposing its id", async () => {
    const user = userEvent.setup();
    let linked = false;
    let postedBody: unknown;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = decodeURIComponent(String(input));
        const method = init?.method ?? "GET";
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (
          url.endsWith(
            `/api/platform/billing/requests/${REQUEST_ID}/link-targets?type=offer&q=КП-000042`,
          )
        ) {
          return jsonResponse(200, {
            items: [
              {
                id: OFFER_ID,
                label: "КП-000042",
                href: `/offers?selected=${OFFER_ID}`,
              },
            ],
            truncated: false,
          });
        }
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}/links`)) {
          postedBody = JSON.parse(String(init?.body));
          linked = true;
          return jsonResponse(201, {
            id: "51111111-1111-4111-8111-111111111121",
            tenantId: TENANT_ID,
            requestId: REQUEST_ID,
            type: "offer",
            targetId: OFFER_ID,
            targetLabel: "КП-000042",
            targetHref: `/offers?selected=${OFFER_ID}`,
            createdAt: now,
          });
        }
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}`) && method === "GET") {
          return jsonResponse(200, {
            ...request,
            allowedTransitions: [],
            offerAction: null,
            events: [event],
            links: linked
              ? [
                  {
                    id: "51111111-1111-4111-8111-111111111121",
                    tenantId: TENANT_ID,
                    requestId: REQUEST_ID,
                    type: "offer",
                    targetId: OFFER_ID,
                    targetLabel: "КП-000042",
                    targetHref: `/offers?selected=${OFFER_ID}`,
                    createdAt: now,
                  },
                ]
              : [],
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      }),
    );

    renderSaasApp({ initialEntry: `/billing-requests/${REQUEST_ID}` });

    const typeSelect = await screen.findByRole("combobox", { name: "Тип объекта" });
    expect(typeSelect.tagName).toBe("BUTTON");
    await user.click(screen.getByRole("combobox", { name: "Объект" }));
    await user.type(
      screen.getByRole("searchbox", { name: "Поиск по номеру или названию" }),
      "КП-000042",
    );
    await user.click(await screen.findByRole("option", { name: "КП-000042" }));
    await user.click(screen.getByRole("button", { name: "Добавить связь" }));

    expect(postedBody).toMatchObject({ type: "offer", targetId: OFFER_ID });
    expect(await screen.findByRole("link", { name: "КП-000042" })).toBeDefined();
    expect(screen.queryByText(OFFER_ID)).toBeNull();
  });

  it.each([
    ["ru", "Показаны 100 последних заявок. Уточните фильтры по тенанту, статусу или типу."],
    ["en", "Showing the latest 100 requests. Narrow the tenant, status, or type filters."],
  ] as const)(
    "warns in %s when the authoritative registry is truncated",
    async (language, copy) => {
      await i18n.changeLanguage(language);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
          if (url.endsWith("/api/platform/billing/requests")) {
            return jsonResponse(200, { items: [], truncated: true });
          }
          throw new Error(`Unexpected request: ${url}`);
        }),
      );

      renderSaasApp({ initialEntry: "/billing-requests" });

      expect((await screen.findByRole("alert")).textContent).toContain(copy);
    },
  );

  it("uses authoritative offer actionability and posts a locked idempotent comment", async () => {
    const calls: Array<{ path: string; method: string; body?: unknown }> = [];
    let releaseComment: (() => void) | undefined;
    const pendingComment = new Promise<void>((resolve) => {
      releaseComment = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        calls.push({ path: url, method, ...(body === undefined ? {} : { body }) });
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}`) && method === "GET") {
          return jsonResponse(200, {
            ...request,
            allowedTransitions: ["clarification_required", "offer_prepared"],
            offerAction: {
              offerId: OFFER_ID,
              currentOfferId: OFFER_ID,
              latestDecision: "accepted",
              canRevise: false,
              canCreateInvoice: true,
            },
            events: [event],
            links: [],
          });
        }
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}/comments`)) {
          await pendingComment;
          return jsonResponse(201, { ...event, kind: "platform_comment", message: body.message });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    const user = userEvent.setup();
    renderSaasApp({ initialEntry: `/billing-requests/${REQUEST_ID}` });

    expect(await screen.findByRole("button", { name: "Нужно уточнение" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Выполнена" })).toBeNull();
    expect(screen.getByRole("link", { name: "Создать счёт" }).getAttribute("href")).toBe(
      "/invoices/new",
    );
    expect(screen.getByRole("link", { name: "Создать предложение" }).getAttribute("href")).toBe(
      `/billing-requests/${REQUEST_ID}/offers/new`,
    );
    expect(screen.queryByRole("button", { name: "Создать новую версию" })).toBeNull();

    await user.type(
      screen.getByRole("textbox", { name: "Комментарий Маркиро" }),
      "Нужна спецификация",
    );
    const submit = screen.getByRole("button", { name: "Добавить комментарий" });
    await user.click(submit);
    expect(submit.hasAttribute("disabled")).toBe(true);
    await user.click(submit);
    expect(calls.filter((call) => call.path.endsWith("/comments"))).toHaveLength(1);
    const commentBody = calls.find((call) => call.path.endsWith("/comments"))?.body;
    expect(commentBody).toMatchObject({ message: "Нужна спецификация" });
    expect(commentBody).toHaveProperty("idempotencyKey");
    releaseComment?.();
    await waitFor(() => {
      const input = screen.getByRole("textbox", { name: "Комментарий Маркиро" });
      expect(input).toBeInstanceOf(HTMLTextAreaElement);
      expect(input).toHaveProperty("value", "");
      expect(input).toHaveProperty("maxLength", 2000);
    });
  });

  it("retries an immutable comment attempt and invalidates only request queries", async () => {
    const commentBodies: string[] = [];
    let commentCount = 0;
    const detailBody = {
      ...request,
      allowedTransitions: [],
      offerAction: null,
      events: [event],
      links: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}`) && method === "GET") {
          return jsonResponse(200, detailBody);
        }
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}/comments`)) {
          if (typeof init?.body === "string") commentBodies.push(init.body);
          commentCount += 1;
          if (commentCount === 1) return jsonResponse(503, { code: "temporary" });
          return jsonResponse(201, { ...event, kind: "platform_comment", message: "Exact" });
        }
        if (url.endsWith("/api/platform/billing/requests")) {
          return jsonResponse(200, { items: [], truncated: false });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    const user = userEvent.setup();
    const rendered = renderSaasApp({ initialEntry: `/billing-requests/${REQUEST_ID}` });
    const invalidate = vi.spyOn(rendered.queryClient, "invalidateQueries");

    await user.type(await screen.findByRole("textbox", { name: "Комментарий Маркиро" }), "Exact");
    await user.click(screen.getByRole("button", { name: "Добавить комментарий" }));
    await user.click(await screen.findByRole("button", { name: "Повторить тот же запрос" }));

    await waitFor(() => expect(commentBodies).toHaveLength(2));
    expect(commentBodies[0]).toBe(commentBodies[1]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["platform", "billing", "requests"] });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["platform", "billing", "requests", REQUEST_ID],
    });
  });

  it("freezes every alternate mutation while an ambiguous attempt is retained", async () => {
    const detailBody = {
      ...request,
      allowedTransitions: ["in_progress"],
      offerAction: {
        offerId: OFFER_ID,
        currentOfferId: OFFER_ID,
        latestDecision: "changes_requested",
        canRevise: true,
        canCreateInvoice: false,
      },
      events: [event],
      links: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}`) && method === "GET") {
          return jsonResponse(200, detailBody);
        }
        if (url.endsWith(`/api/platform/billing/requests/${REQUEST_ID}/comments`)) {
          return jsonResponse(503, { code: "temporary" });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    const user = userEvent.setup();
    renderSaasApp({ initialEntry: `/billing-requests/${REQUEST_ID}` });

    await user.type(await screen.findByRole("textbox", { name: "Комментарий Маркиро" }), "Frozen");
    await user.click(screen.getByRole("button", { name: "Добавить комментарий" }));
    expect(await screen.findByRole("button", { name: "Повторить тот же запрос" })).toBeDefined();

    expect(screen.getByRole("textbox", { name: "Комментарий Маркиро" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByRole("button", { name: "В работе" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Создать новую версию" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByRole("combobox", { name: "Объект" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("link", { name: "Создать предложение" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Выпустить акт" })).toBeNull();
  });
});
