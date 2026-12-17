import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { IS_PLATFORM_ONLY } from "../src/server-profile.js";
import {
  renderSaasApp,
  jsonResponse,
  ACCOUNTANT_ME,
  PLATFORM_ADMIN_ME,
  SUPPORT_ME,
} from "./render.js";

const id = "00000000-0000-4000-8000-000000000601";
const episode = {
  id,
  messages: [
    {
      id: "00000000-0000-4000-8000-000000000602",
      direction: "customer",
      text: "Помогите с маркировкой",
      occurredAt: "2026-10-06T10:00:00.000Z",
      delivery: "sent",
    },
  ],
  nextCursor: null,
  proposal: null,
  request: null,
  sync: { state: "healthy", lastSyncedAt: null, errorCode: null },
};

// Exercise the dormant legacy routes here. Shell tests use the real feature flag.
vi.mock("../src/features.js", () => ({ SUPPORT_CHAT_ENABLED: true }));
const proposalTest = it.skipIf(IS_PLATFORM_ONLY);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

proposalTest.each(["declined", "pending"])(
  "lets the current writer issue a fresh proposal after %s",
  async (state) => {
    const proposal = {
      id: "00000000-0000-4000-8000-000000000604",
      revision: 1,
      title: "Old proposal",
      summary: "Old issue",
      noticeVersion: "support-transcript-v1",
      state,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
        if (url.endsWith(`/api/platform/support-chat/episodes/${id}`))
          return jsonResponse(200, { ...episode, proposal });
        if (url.endsWith("/proposals")) {
          const body = JSON.parse(String(init?.body));
          return jsonResponse(201, {
            ...proposal,
            id: "00000000-0000-4000-8000-000000000605",
            revision: 2,
            title: body.title,
            summary: body.summary,
            state: "pending",
          });
        }
        throw Error(url);
      }),
    );
    renderSaasApp({ initialEntry: `/support/${id}` });
    await screen.findByText("Old proposal");
    fireEvent.change(screen.getByRole("textbox", { name: "Заголовок обращения" }), {
      target: { value: "Fresh proposal" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Краткое описание" }), {
      target: { value: "Fresh summary" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Предложить создание обращения" }));
    expect(await screen.findByRole("heading", { name: "Fresh proposal" })).toBeTruthy();
    expect(screen.queryByText("Old issue")).toBeNull();
  },
);

it("lets a billing reader open a private support episode and see its public messages", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, ACCOUNTANT_ME);
      if (url.endsWith("/api/platform/support-chat/episodes"))
        return jsonResponse(200, {
          items: [{ ...episode, messages: undefined, nextCursor: undefined }],
          nextCursor: null,
        });
      if (url.endsWith(`/api/platform/support-chat/episodes/${id}`))
        return jsonResponse(200, episode);
      throw Error(url);
    }),
  );
  renderSaasApp({ initialEntry: "/support" });
  fireEvent.click(await screen.findByRole("link", { name: "Вопрос" }));
  expect(await screen.findByText("Помогите с маркировкой")).toBeTruthy();
  if (IS_PLATFORM_ONLY) {
    expect(screen.queryByRole("textbox", { name: "Заголовок обращения" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Предложить создание обращения/ })).toBeNull();
  } else {
    expect(screen.getByRole("button", { name: /Предложить создание обращения/ })).toBeTruthy();
  }
});

it("requires operator review when historical consent notice is unknown", async () => {
  const broken = {
    ...episode,
    sync: { state: "error", lastSyncedAt: null, errorCode: "consent_notice_unknown" },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
      if (url.endsWith(`/api/platform/support-chat/episodes/${id}`))
        return jsonResponse(200, broken);
      throw Error(url);
    }),
  );
  renderSaasApp({ initialEntry: `/support/${id}` });
  expect(await screen.findByText(/нет подтверждённого предупреждения/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Повторить синхронизацию/ })).toBeNull();
});

it("lets a billing writer schedule retry for a failed transcript sync", async () => {
  const broken = {
    ...episode,
    sync: { state: "error", lastSyncedAt: null, errorCode: "sync_failed" },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
      if (url.endsWith(`/api/platform/support-chat/episodes/${id}`))
        return jsonResponse(200, broken);
      if (url.endsWith("/retry-sync"))
        return jsonResponse(200, {
          ...broken,
          sync: { state: "pending", lastSyncedAt: null, errorCode: null },
        });
      throw Error(url);
    }),
  );
  renderSaasApp({ initialEntry: `/support/${id}` });
  expect(await screen.findByText("Ошибка синхронизации истории")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Повторить синхронизацию/ }));
  await waitFor(() => expect(screen.getByText(/синхронизируется/)).toBeTruthy());
});

it("denies a current operator without billing.read before fetching support data", async () => {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/platform/me")) return jsonResponse(200, SUPPORT_ME);
    throw Error(`Unexpected support fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  renderSaasApp({ initialEntry: "/support" });
  expect(await screen.findByText("Нет доступа к чатам поддержки")).toBeTruthy();
  expect(fetcher.mock.calls.some(([input]) => String(input).includes("/support-chat/"))).toBe(
    false,
  );
});

proposalTest(
  "proposes escalation from the operator panel and shows pending customer decision",
  async () => {
    const proposal = {
      id: "00000000-0000-4000-8000-000000000604",
      revision: 1,
      title: "Проверить код",
      summary: "Ошибка маркировки",
      noticeVersion: "support-transcript-v1",
      state: "pending",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, ACCOUNTANT_ME);
        if (url.endsWith(`/api/platform/support-chat/episodes/${id}`) && !init?.method)
          return jsonResponse(200, episode);
        if (url.endsWith("/proposals")) return jsonResponse(200, proposal);
        throw Error(url);
      }),
    );
    renderSaasApp({ initialEntry: `/support/${id}` });
    await screen.findByText("Помогите с маркировкой");
    fireEvent.change(screen.getByRole("textbox", { name: "Заголовок обращения" }), {
      target: { value: proposal.title },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Краткое описание" }), {
      target: { value: proposal.summary },
    });
    fireEvent.click(screen.getByRole("button", { name: "Предложить создание обращения" }));
    expect(await screen.findByText("Ожидает решения клиента")).toBeTruthy();
  },
);

proposalTest(
  "resets proposal draft and fences an old mutation when one operator changes episodes",
  async () => {
    const secondId = "00000000-0000-4000-8000-000000000611";
    let release: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/platform/me")) return jsonResponse(200, ACCOUNTANT_ME);
        if (url.endsWith(`/api/platform/support-chat/episodes/${id}`) && !init?.method)
          return jsonResponse(200, episode);
        if (url.endsWith(`/api/platform/support-chat/episodes/${secondId}`) && !init?.method)
          return jsonResponse(200, {
            ...episode,
            id: secondId,
            messages: [
              {
                ...episode.messages[0],
                id: "00000000-0000-4000-8000-000000000612",
                text: "Второй вопрос",
              },
            ],
          });
        if (url.endsWith(`/api/platform/support-chat/episodes/${id}/proposals`))
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        throw Error(url);
      }),
    );
    const app = renderSaasApp({ initialEntry: `/support/${id}` });
    await screen.findByText("Помогите с маркировкой");
    fireEvent.change(screen.getByRole("textbox", { name: "Заголовок обращения" }), {
      target: { value: "Старый заголовок" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Краткое описание" }), {
      target: { value: "Старое описание" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Предложить создание обращения" }));
    await waitFor(() => expect(release).toBeTypeOf("function"));
    await act(async () => {
      await app.router.navigate(`/support/${secondId}`);
    });
    expect(await screen.findByText("Второй вопрос")).toBeTruthy();
    expect(
      (screen.getByRole("textbox", { name: "Заголовок обращения" }) as HTMLInputElement).value,
    ).toBe("");
    expect(
      (screen.getByRole("textbox", { name: "Краткое описание" }) as HTMLTextAreaElement).value,
    ).toBe("");
    await act(async () => {
      release!(
        jsonResponse(200, {
          id: "00000000-0000-4000-8000-000000000613",
          revision: 1,
          title: "Старый заголовок",
          summary: "Старое описание",
          noticeVersion: "support-transcript-v1",
          state: "pending",
        }),
      );
    });
    expect(screen.queryByText("Старый заголовок")).toBeNull();
  },
);

it("shows an older-page failure and removes history after a 403", async () => {
  let status = 503;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, ACCOUNTANT_ME);
      if (url.includes("cursor=older")) return jsonResponse(status, { code: "UNAVAILABLE" });
      if (url.endsWith(`/api/platform/support-chat/episodes/${id}`))
        return jsonResponse(200, { ...episode, nextCursor: "older" });
      throw Error(url);
    }),
  );
  renderSaasApp({ initialEntry: `/support/${id}` });
  await screen.findByText("Помогите с маркировкой");
  fireEvent.click(screen.getByRole("button", { name: "Ранние сообщения" }));
  expect(await screen.findByText(/Не удалось загрузить ранние сообщения/)).toBeTruthy();
  status = 403;
  fireEvent.click(screen.getByRole("button", { name: /Повторить загрузку/ }));
  expect(await screen.findByText(/Нет доступа к чатам поддержки/)).toBeTruthy();
  expect(screen.queryByText("Помогите с маркировкой")).toBeNull();
});

it("ignores a late older page from a different episode", async () => {
  const secondId = "00000000-0000-4000-8000-000000000621";
  let release: ((value: Response) => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, ACCOUNTANT_ME);
      if (url.includes("cursor=older"))
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      if (url.endsWith(`/api/platform/support-chat/episodes/${id}`))
        return jsonResponse(200, { ...episode, nextCursor: "older" });
      if (url.endsWith(`/api/platform/support-chat/episodes/${secondId}`))
        return jsonResponse(200, {
          ...episode,
          id: secondId,
          messages: [{ ...episode.messages[0], id: secondId, text: "Второй вопрос" }],
        });
      throw Error(url);
    }),
  );
  const app = renderSaasApp({ initialEntry: `/support/${id}` });
  await screen.findByText("Помогите с маркировкой");
  fireEvent.click(screen.getByRole("button", { name: "Ранние сообщения" }));
  await waitFor(() => expect(release).toBeTypeOf("function"));
  await act(async () => {
    await app.router.navigate(`/support/${secondId}`);
  });
  expect(await screen.findByText("Второй вопрос")).toBeTruthy();
  await act(async () => {
    release!(
      jsonResponse(200, {
        ...episode,
        messages: [
          {
            ...episode.messages[0],
            id: "00000000-0000-4000-8000-000000000622",
            text: "Чужая старая история",
          },
        ],
      }),
    );
  });
  expect(screen.queryByText("Чужая старая история")).toBeNull();
  expect(screen.getByText("Второй вопрос")).toBeTruthy();
});

const nextId = "00000000-0000-4000-8000-000000000650";
const linked = {
  id: nextId,
  request: { id: "00000000-0000-4000-8000-000000000603", number: "BR-203", status: "in_progress" },
  proposal: null,
  sync: { state: "error", errorCode: "sync_failed", lastSyncedAt: "2026-10-06T10:01:00Z" },
};
it("separates chat and request links, searches the current page and preserves the tenant and cursor on return", async () => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
    if (url.includes("/tenants")) return jsonResponse(200, { items: [], total: 0 });
    paths.push(url);
    if (url.endsWith("/" + nextId)) return jsonResponse(200, { ...episode, ...linked });
    if (url.includes("cursor=")) return jsonResponse(200, { items: [linked], nextCursor: null });
    return jsonResponse(200, {
      items: [{ id, proposal: null, request: null, sync: episode.sync }],
      nextCursor: id,
    });
  });
  const user = userEvent.setup();
  renderSaasApp({ initialEntry: "/support" });
  await screen.findByRole("table", { name: "Диалоги" });
  await user.click(screen.getByRole("button", { name: "Искать по ID организации" }));
  await user.type(screen.getByLabelText("ID организации"), "site A");
  await user.click(screen.getByRole("button", { name: "Показать" }));
  await user.click(await screen.findByRole("button", { name: "Следующая страница" }));
  const request = await screen.findByRole("link", { name: "BR-203" });
  expect(request.getAttribute("href")).toBe("/billing-requests/" + linked.request.id);
  expect(screen.getAllByText("BR-203")).toHaveLength(1);
  expect(screen.getByText("В работе")).toBeDefined();
  expect(screen.getByText("Ошибка")).toBeDefined();
  expect(paths.at(-1)).toBe(
    "/api/platform/support-chat/episodes?cursor=" + id + "&tenantId=site+A",
  );
  const search = screen.getByRole("searchbox");
  await user.type(search, "no-match");
  expect(screen.queryByRole("link", { name: "BR-203" })).toBeNull();
  await user.clear(search);
  await user.type(search, "br-2");
  await user.click(screen.getByRole("link", { name: "Вопрос" }));
  await screen.findByText("Помогите с маркировкой");
  expect(screen.getByRole("link", { name: "BR-203" }).getAttribute("href")).toBe(
    "/billing-requests/" + linked.request.id,
  );
  await user.click(screen.getByRole("link", { name: "К списку диалогов" }));
  await screen.findByRole("link", { name: "BR-203" });
  await user.click(screen.getByRole("button", { name: "Предыдущая страница" }));
  await screen.findByRole("link", { name: "Вопрос" });
  expect(paths.at(-1)).toBe("/api/platform/support-chat/episodes?tenantId=site+A");
});
it("renders delivery state and preserves paged history while retrying a failed sync", async () => {
  const older = {
    ...episode.messages[0],
    id: nextId,
    text: "Старый ответ",
    direction: "operator",
    occurredAt: "2026-10-06T08:30:00Z",
  };
  const detail = {
    ...episode,
    messages: [{ ...episode.messages[0], delivery: "uncertain" }],
    sync: linked.sync,
    nextCursor: "older",
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
    if (url.includes("cursor="))
      return jsonResponse(200, {
        ...detail,
        messages: [older, ...detail.messages],
        nextCursor: null,
      });
    if (url.endsWith("retry-sync"))
      return jsonResponse(200, {
        ...detail,
        sync: { ...linked.sync, state: "pending", errorCode: null },
      });
    return jsonResponse(200, detail);
  });
  renderSaasApp({ initialEntry: "/support/" + id });
  await screen.findByText("Доставка не подтверждена");
  fireEvent.click(screen.getByRole("button", { name: "Ранние сообщения" }));
  await screen.findByText("Старый ответ");
  fireEvent.click(screen.getByRole("button", { name: "Повторить синхронизацию" }));
  await screen.findByText("История синхронизируется");
  expect(screen.getByText("Старый ответ")).toBeDefined();
  expect(screen.getAllByText("Помогите с маркировкой")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Ранние сообщения" })).toBeNull();
});
it("hides private history and evicts it if a sync attempt is denied", async () => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/me")) return jsonResponse(200, PLATFORM_ADMIN_ME);
    if (url.endsWith("/retry-sync")) return jsonResponse(403, { code: "platform_forbidden" });
    return jsonResponse(200, { ...episode, sync: linked.sync });
  });
  const { queryClient } = renderSaasApp({ initialEntry: "/support/" + id });
  fireEvent.click(await screen.findByRole("button", { name: "Повторить синхронизацию" }));
  await screen.findByText("Нет доступа к чатам поддержки");
  expect(screen.queryByText("Помогите с маркировкой")).toBeNull();
  expect(
    queryClient.getQueryData(["platform", "support", PLATFORM_ADMIN_ME.userId, id]),
  ).toBeUndefined();
});
it("does not fetch an invalid chat identifier", async () => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    paths.push(String(input));
    return jsonResponse(200, ACCOUNTANT_ME);
  });
  renderSaasApp({ initialEntry: "/support/invalid" });
  await screen.findByText("Некорректный ID диалога.");
  expect(paths.some((path) => path.includes("/support-chat"))).toBe(false);
});

it("keeps a different conversation out of the selected workspace on an inconsistent response", async () => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    String(input).endsWith("/me")
      ? jsonResponse(200, PLATFORM_ADMIN_ME)
      : jsonResponse(200, { ...episode, id: nextId }),
  );
  renderSaasApp({ initialEntry: "/support/" + id });
  expect(await screen.findByText("Не удалось загрузить диалог")).toBeDefined();
  expect(screen.queryByText("Помогите с маркировкой")).toBeNull();
});
it("prints the correct delivery labels and provides a shortcut to the conversation details", async () => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    String(input).endsWith("/me")
      ? jsonResponse(200, PLATFORM_ADMIN_ME)
      : jsonResponse(200, {
          ...episode,
          messages: [
            { ...episode.messages[0], delivery: "failed" },
            { ...episode.messages[0], id: nextId, text: "Уточнение", delivery: "pending" },
          ],
        }),
  );
  renderSaasApp({ initialEntry: "/support/" + id });
  await screen.findByText("Не отправлено");
  expect(screen.getByText("Отправляется")).toBeDefined();
  const jump = screen.getByRole("link", { name: "О диалоге" });
  expect(jump.getAttribute("href")).toBe("#support-info");
  expect(screen.getByRole("complementary", { name: "О диалоге" }).id).toBe("support-info");
});
