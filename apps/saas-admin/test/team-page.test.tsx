import { cleanup, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCOUNTANT_ME,
  PLATFORM_ADMIN_ME,
  SUPPORT_ME,
  jsonResponse,
  renderSaasApp,
} from "./render.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const people = ["active", "invited", "suspended"].map((status, i) => ({
  id: "operator-" + i,
  name: ["Анна Мирова", "Иван Петров", "Пётр Иванов"][i],
  email: status + "@example.org",
  role: i === 0 ? "support" : "accountant",
  status,
  twoFactorReady: status !== "invited",
  createdAt: "2026-08-12T08:00:00.000Z",
}));
function setup(me: unknown = PLATFORM_ADMIN_ME) {
  const admin = {
    ...people[0],
    id: PLATFORM_ADMIN_ME.userId,
    name: "Администратор",
    email: "owner@example.org",
    role: "platform_admin",
  };
  const requests: string[] = [];
  const writes: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/api/platform/me")) return jsonResponse(200, me);
      requests.push(url);
      if (url.endsWith("/team") && (!init.method || init.method === "GET"))
        return jsonResponse(200, [...people, admin]);
      writes.push({ method: init.method, url, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/activation/renew"))
        return jsonResponse(200, {
          userId: "operator-1",
          deliveryId: "11111111-1111-4111-8111-111111111111",
        });
      if (url.endsWith("/team")) {
        if (writes.length === 1) return jsonResponse(409, { code: "platform_user_exists" });
        return jsonResponse(201, {
          userId: "new-user",
          deliveryId: "11111111-1111-4111-8111-111111111111",
        });
      }
      return jsonResponse(200, { status: true });
    }),
  );
  renderSaasApp({ initialEntry: "/team" });
  return { requests, writes };
}
describe("TeamPage", () => {
  it.each([SUPPORT_ME, ACCOUNTANT_ME])(
    "does not load the roster on direct navigation for $role",
    async (me) => {
      const { requests } = setup(me);
      expect(await screen.findByText("У вас нет доступа к управлению командой.")).toBeDefined();
      expect(requests.filter((url) => url.includes("/team"))).toEqual([]);
      expect(screen.queryByRole("button", { name: "Пригласить коллегу" })).toBeNull();
    },
  );
  it("locks the last active administrator's role and access", async () => {
    const { writes } = setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /owner@example.org/ }));
    const panel = within(screen.getByRole("dialog"));
    expect(panel.getByRole("combobox").hasAttribute("disabled")).toBe(true);
    expect(panel.getByRole("button", { name: "Приостановить" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(writes).toEqual([]);
  });
  it("renews only after confirmation and refreshes the team", async () => {
    const { writes, requests } = setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /invited@example.org/ }));
    await user.click(screen.getByRole("button", { name: "Повторить активацию" }));
    expect(writes).toEqual([]);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Повторить активацию" }),
    );
    await screen.findByText("Письмо для активации поставлено в очередь.");
    expect(writes).toEqual([
      { url: "/api/platform/team/operator-1/activation/renew", method: "POST", body: {} },
    ]);
    expect(requests.filter((url) => url.endsWith("/team"))).toHaveLength(2);
  });
  it("narrows the roster and only renews pending invitations", async () => {
    const { writes } = setup();
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox");
    await user.type(search, "пЕТРов");
    expect(screen.queryByText("Анна Мирова")).toBeNull();
    await user.click(screen.getByRole("button", { name: /invited@example.org/ }));
    let panel = within(screen.getByRole("dialog"));
    expect(panel.getByRole("button", { name: "Повторить активацию" })).toBeDefined();
    expect(panel.queryByRole("button", { name: "Сбросить 2FA" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.clear(search);
    await user.click(screen.getByRole("button", { name: /suspended@example.org/ }));
    panel = within(screen.getByRole("dialog"));
    expect(panel.queryByRole("button", { name: "Повторить активацию" })).toBeNull();
    expect(panel.queryByRole("button", { name: "Приостановить" })).toBeNull();
    expect(panel.getByRole("button", { name: "Сбросить 2FA" })).toBeDefined();
    expect(writes).toEqual([]);
  });
  it("validates invitations, keeps failed input and submits the normalized address", async () => {
    const { writes } = setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Пригласить коллегу" }));
    const panel = within(screen.getByRole("dialog"));
    const email = panel.getByLabelText("Email");
    const send = panel.getByRole("button", { name: "Отправить приглашение" });
    await user.type(email, "broken");
    await user.click(send);
    expect(writes).toEqual([]);
    await user.clear(email);
    await user.type(email, "Active@Example.org");
    await user.click(send);
    expect(await panel.findByText("Оператор с таким email уже есть в команде.")).toBeDefined();
    expect((email as HTMLInputElement).value).toBe("Active@Example.org");
    await user.clear(email);
    await user.type(email, "New@Example.org");
    await user.click(send);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes[1]).toEqual({
      method: "POST",
      url: "/api/platform/team",
      body: { email: "new@example.org", role: "support" },
    });
  });
  it.each([
    ["Сбросить 2FA", "2fa/recover"],
    ["Приостановить", "suspend"],
  ])("requires explicit confirmation to %s", async (label, endpoint) => {
    const { writes } = setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /active@example.org/ }));
    const action = screen.getByRole("button", { name: label });
    await user.click(action);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Отмена" }),
    );
    expect(writes).toEqual([]);
    await user.click(action);
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: label }));
    await waitFor(() =>
      expect(writes).toEqual([
        { method: "POST", url: "/api/platform/team/operator-0/" + endpoint, body: {} },
      ]),
    );
  });
});
