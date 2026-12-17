import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { authState, fakeAuthClient, jsonResponse, readySession, renderSaasApp } from "./render.js";
import { installOperationsApi } from "./operationsFixtures.js";
import { installLeadsApi, LEAD_ID } from "./leads-fixtures.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("platform authentication", () => {
  it("uses the official Markiro identity in the platform-operations auth shell", async () => {
    renderSaasApp({ initialEntry: "/login", state: authState() });

    const logos = await screen.findAllByRole("img", { name: "Логотип Маркиро" });
    expect(logos).toHaveLength(1);
    expect(screen.getByRole("main").contains(logos[0] ?? null)).toBe(true);
    expect(logos.every((logo) => logo.querySelector("img"))).toBe(true);
    expect(
      screen.getByRole("complementary", { name: "Операционный контур Markiro" }),
    ).toBeDefined();
  });

  it("keeps transient session checks free of controls that disappear on navigation", async () => {
    renderSaasApp({ state: authState({ sessionPending: true }) });
    expect(await screen.findByRole("status")).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("removes the backend activation fragment from browser history and exchanges it only once", async () => {
    const activationToken = "backend-produced-activation-token-2026";
    window.history.replaceState(null, "", `/activate#token=${activationToken}`);
    const requests: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: String(input), body: JSON.parse(String(init.body)) });
        return jsonResponse(200, { twoFactorEnrollmentRequired: true });
      }),
    );
    const activation = renderSaasApp({ initialEntry: "/activate", state: authState() });

    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(window.location.pathname).toBe("/activate");
    expect(window.location.search).toBe("");
    expect(window.location.href).not.toContain(activationToken);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Новый пароль"), "correct horse battery staple");
    await user.type(screen.getByLabelText("Повторите пароль"), "correct horse battery staple");
    await user.click(screen.getByRole("button", { name: "Активировать доступ" }));

    expect(await screen.findByText("Доступ активирован")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Активировать доступ" })).toBeNull();
    expect(requests).toEqual([
      {
        url: "/api/platform/activation/complete",
        body: { token: activationToken, password: "correct horse battery staple" },
      },
    ]);

    activation.unmount();
    renderSaasApp({ initialEntry: "/activate", state: authState() });
    expect(
      (await screen.findByRole("link", { name: "Перейти ко входу" })).getAttribute("href"),
    ).toBe("/login");
    expect(screen.queryByLabelText("Новый пароль")).toBeNull();
    expect(screen.queryByRole("button", { name: "Активировать доступ" })).toBeNull();

    expect(
      await screen.findByText(
        "Активация недоступна. Запросите новую ссылку у администратора платформы.",
      ),
    ).toBeDefined();
    expect(window.location.hash).toBe("");
    expect(requests).toHaveLength(1);
  });

  it("does not accept a malformed activation success", async () => {
    window.history.replaceState(null, "", "/activate#token=backend-produced-activation-token-2026");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { twoFactorEnrollmentRequired: false })),
    );
    renderSaasApp({ initialEntry: "/activate", state: authState() });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Новый пароль"), "correct horse battery staple");
    await user.type(screen.getByLabelText("Повторите пароль"), "correct horse battery staple");
    await user.click(screen.getByRole("button", { name: "Активировать доступ" }));

    expect(
      await screen.findByText(
        "Активация недоступна. Запросите новую ссылку у администратора платформы.",
      ),
    ).toBeDefined();
    expect(screen.queryByText("Доступ активирован")).toBeNull();
    expect(screen.queryByLabelText("Новый пароль")).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("does not open a protected page for a malformed platform principal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/api/platform/me")) {
          return jsonResponse(200, {
            userId: "platform-user-1",
            role: "support",
            capabilities: ["billing.write"],
            twoFactorReady: true,
          });
        }
        return jsonResponse(200, []);
      }),
    );
    renderSaasApp({ initialEntry: "/catalog", state: authState({ session: readySession(true) }) });

    expect(await screen.findByText("Формат ответа платформы изменился")).toBeDefined();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Каталог" })).toBeNull();
  });

  it("routes a password sign-in that needs 2FA to the TOTP challenge", async () => {
    const state = authState({ signInResult: { data: { twoFactorRedirect: true }, error: null } });
    renderSaasApp({ initialEntry: "/login", state });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Электронная почта"), "operator@example.invalid");
    await user.type(screen.getByLabelText("Пароль"), "password-value");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByRole("heading", { name: "Код из приложения" })).toBeDefined();
    expect(window.sessionStorage.getItem("markiro.platform.2fa-challenge")).toBe("pending");
  });

  it("opens the requested lead after password and TOTP verification", async () => {
    installLeadsApi();
    const state = authState({ signInResult: { data: { twoFactorRedirect: true }, error: null } });
    const app = renderSaasApp({ initialEntry: `/leads/${LEAD_ID}`, state });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Электронная почта"), "operator@example.invalid");
    await user.type(screen.getByLabelText("Пароль"), "password-value");
    await user.click(screen.getByRole("button", { name: "Войти" }));
    await user.type(await screen.findByLabelText("Код из приложения"), "123456");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByRole("heading", { name: "ООО «Пивоварня»" })).toBeDefined();
    expect(app.router.state.location.pathname).toBe(`/leads/${LEAD_ID}`);
  });

  it.each(["challenge", "enroll"])("preserves the lead destination during %s", async (mode) => {
    installLeadsApi();
    if (mode === "challenge") {
      window.sessionStorage.setItem("markiro.platform.2fa-challenge", "pending");
    }
    const app = renderSaasApp({
      initialEntry: `/leads/${LEAD_ID}`,
      state: authState({ session: mode === "enroll" ? readySession(false) : null }),
    });
    const user = userEvent.setup();
    if (mode === "enroll") {
      await user.type(await screen.findByLabelText("Пароль"), "password-value");
      await user.click(screen.getByRole("button", { name: "Создать ключ 2FA" }));
    }
    await user.type(await screen.findByLabelText("Код из приложения"), "123456");
    await user.click(
      screen.getByRole("button", { name: mode === "challenge" ? "Войти" : "Подтвердить код" }),
    );

    expect(await screen.findByRole("heading", { name: "ООО «Пивоварня»" })).toBeDefined();
    expect(app.router.state.location.pathname).toBe(`/leads/${LEAD_ID}`);
  });

  it("restores a pending Better Auth challenge after refresh and protected-route navigation", async () => {
    window.sessionStorage.setItem("markiro.platform.2fa-challenge", "pending");
    const firstRender = renderSaasApp({ initialEntry: "/catalog", state: authState() });

    expect(await screen.findByRole("heading", { name: "Код из приложения" })).toBeDefined();
    firstRender.unmount();

    renderSaasApp({ initialEntry: "/catalog", state: authState() });
    expect(await screen.findByRole("heading", { name: "Код из приложения" })).toBeDefined();

    await userEvent.click(screen.getByRole("link", { name: "Отменить проверку" }));
    expect(await screen.findByRole("heading", { name: "Вход в платформу" })).toBeDefined();
    expect(window.sessionStorage.getItem("markiro.platform.2fa-challenge")).toBeNull();
  });

  it("forces an authenticated user without 2FA into enrollment", async () => {
    renderSaasApp({
      initialEntry: "/catalog",
      state: authState({ session: readySession(false) }),
    });

    expect(await screen.findByRole("heading", { name: "Настройте 2FA" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Каталог" })).toBeNull();
  });

  it("renders a scannable QR code and keeps the manual TOTP key during enrollment", async () => {
    const state = authState({ session: readySession(false) });
    renderSaasApp({
      initialEntry: "/two-factor?mode=enroll",
      state,
      client: fakeAuthClient(state),
    });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Пароль"), "password-value");
    await user.click(screen.getByRole("button", { name: "Создать ключ 2FA" }));

    const qrCode = await screen.findByRole("img", {
      name: "QR-код для настройки двухфакторной аутентификации",
    });
    expect(qrCode.tagName).toBe("svg");
    expect(qrCode.querySelectorAll("path").length).toBeGreaterThan(0);
    expect(screen.getByText(state.enrollment.totpURI).closest("details")?.open).toBe(false);
    await user.click(screen.getByText("Добавить ключ вручную"));
    expect(screen.getByText(state.enrollment.totpURI).closest("details")?.open).toBe(true);
    for (const code of state.enrollment.backupCodes) expect(screen.getByText(code)).toBeDefined();
  });

  it("accepts a TOTP challenge and opens the operational overview", async () => {
    window.sessionStorage.setItem("markiro.platform.2fa-challenge", "pending");
    installOperationsApi();
    const state = authState();
    renderSaasApp({ initialEntry: "/two-factor?mode=challenge", state });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Код из приложения"), "123456");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByRole("heading", { name: "Обзор" })).toBeDefined();
    expect(window.sessionStorage.getItem("markiro.platform.2fa-challenge")).toBeNull();
  });

  it.each(["https://outside.example/leads", "//outside.example/leads", "/\\outside.example"])(
    "ignores an external return destination %s after TOTP",
    async (from) => {
      window.sessionStorage.setItem("markiro.platform.2fa-challenge", "pending");
      installOperationsApi();
      const app = renderSaasApp({
        initialEntry: { pathname: "/two-factor", state: { from } },
        state: authState(),
      });
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Код из приложения"), "123456");
      await user.click(screen.getByRole("button", { name: "Войти" }));

      expect(await screen.findByRole("heading", { name: "Обзор" })).toBeDefined();
      expect(app.router.state.location.pathname).toBe("/");
    },
  );

  it("clears an expired challenge marker and returns to login", async () => {
    window.sessionStorage.setItem("markiro.platform.2fa-challenge", "pending");
    const state = authState({
      verifyTotpResult: {
        data: null,
        error: { code: "INVALID_TWO_FACTOR_COOKIE", message: "Expired challenge" },
      },
    });
    renderSaasApp({ initialEntry: "/two-factor?mode=challenge", state });
    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Код из приложения"), "123456");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByRole("heading", { name: "Вход в платформу" })).toBeDefined();
    expect(screen.getByText("Время подтверждения истекло. Войдите ещё раз.")).toBeDefined();
    expect(window.sessionStorage.getItem("markiro.platform.2fa-challenge")).toBeNull();
  });

  it("uses a backup code to invalidate old sessions and requires fresh enrollment", async () => {
    const state = authState();
    renderSaasApp({ initialEntry: "/recovery", state, client: fakeAuthClient(state) });
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Резервный код"), "alpha-one");
    await user.type(screen.getByLabelText("Пароль"), "password-value");
    await user.click(screen.getByRole("button", { name: "Восстановить доступ" }));

    expect(await screen.findByRole("heading", { name: "Настройте 2FA" })).toBeDefined();
    expect(screen.getByText("Прежние сеансы завершены. Настройте новый ключ 2FA.")).toBeDefined();
  });

  it("validates the password before consuming the link and blocks concurrent exchanges", async () => {
    window.history.replaceState(null, "", "/activate#token=" + crypto.randomUUID());
    let resolveExchange: ((response: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      resolveExchange = resolve;
    });
    const fetch = vi.fn(() => pending);
    vi.stubGlobal("fetch", fetch);
    renderSaasApp({ initialEntry: "/activate", state: authState() });
    const password = await screen.findByLabelText("Новый пароль");
    const confirm = screen.getByLabelText("Повторите пароль");
    const button = screen.getByRole("button", { name: "Активировать доступ" });
    const form = button.closest("form");
    if (!form) throw new Error("Missing activation form");
    for (const field of [password, confirm])
      fireEvent.change(field, { target: { value: "x".repeat(129) } });
    fireEvent.submit(form);
    await waitFor(() => expect(password.getAttribute("aria-invalid")).toBe("true"));
    expect(fetch).not.toHaveBeenCalled();
    for (const field of [password, confirm])
      fireEvent.change(field, { target: { value: "x".repeat(12) } });
    fireEvent.submit(form);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.submit(form);
    expect(screen.queryByRole("alert")).toBeNull();
    if (!resolveExchange) throw new Error("Missing activation request");
    resolveExchange(jsonResponse(200, { twoFactorEnrollmentRequired: true }));
    expect(await screen.findByText("Доступ активирован")).toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("pastes a grouped code into one autofill field and offers a fresh attempt after rejection", async () => {
    const client = fakeAuthClient(
      authState({ verifyTotpResult: { data: null, error: { message: "internal failure" } } }),
    );
    const verify = vi.spyOn(client.twoFactor, "verifyTotp");
    renderSaasApp({ initialEntry: "/two-factor?mode=challenge", client });
    const user = userEvent.setup();
    const input = await screen.findByLabelText("Код из приложения");
    expect(input.getAttribute("autocomplete")).toBe("one-time-code");
    expect(input.getAttribute("inputmode")).toBe("numeric");
    await user.type(input, "91");
    await user.keyboard("{Enter}");
    await screen.findByText("Введите 6 цифр");
    expect(verify).not.toHaveBeenCalled();
    await user.paste("012 345");
    await user.keyboard("{Enter}");
    await screen.findByText("Проверьте код или дождитесь нового и попробуйте ещё раз.");
    expect(verify).toHaveBeenCalledWith({ code: "012345", trustDevice: false });
    expect(screen.queryByText("internal failure")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input).toHaveProperty("value", "");
  });

  it("retains the internal destination through recovery and fresh enrollment", async () => {
    const app = renderSaasApp({ initialEntry: "/catalog?tab=plans#rates", state: authState() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("link", { name: "Использовать резервный код" }));
    await user.type(await screen.findByLabelText("Резервный код"), "example");
    await user.type(screen.getByLabelText("Пароль"), "example-value");
    await user.click(screen.getByRole("button", { name: "Восстановить доступ" }));
    await screen.findByRole("heading", { name: "Настройте 2FA" });
    expect(app.router.state.location.state).toMatchObject({
      from: "/catalog?tab=plans#rates",
      recoveryComplete: true,
    });
  });

  it("keeps a failed sign-in usable after a network interruption", async () => {
    const client = fakeAuthClient(authState());
    vi.spyOn(client.signIn, "email").mockRejectedValueOnce(new Error("network"));
    renderSaasApp({ initialEntry: "/login", client });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Электронная почта"), "operator@example.invalid");
    await user.type(screen.getByLabelText("Пароль"), "example-value");
    await user.click(screen.getByRole("button", { name: "Войти" }));
    expect(await screen.findByText("Проверьте соединение и повторите попытку.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Войти" })).toHaveProperty("disabled", false);
  });

  it("retries the failed recovery step without spending another backup code", async () => {
    const client = fakeAuthClient(authState());
    const verify = vi.spyOn(client.twoFactor, "verifyBackupCode");
    const disable = vi
      .spyOn(client.twoFactor, "disable")
      .mockResolvedValueOnce({ data: null, error: { code: "INVALID_PASSWORD" } });
    const revoke = vi
      .spyOn(client, "revokeOtherSessions")
      .mockRejectedValueOnce(new Error("network"));
    renderSaasApp({ initialEntry: "/recovery", client });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Резервный код"), "example");
    await user.type(screen.getByLabelText("Пароль"), "example-value");
    await user.click(screen.getByRole("button", { name: "Восстановить доступ" }));
    await screen.findByText("Код принят. Проверьте пароль и попробуйте ещё раз.");
    expect(screen.queryByLabelText("Резервный код")).toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Пароль"), "correct-example");
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    await screen.findByText("Не удалось завершить остальные сеансы. Повторите попытку.");
    expect(screen.queryByLabelText("Пароль")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    await screen.findByRole("heading", { name: "Настройте 2FA" });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(disable).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledTimes(2);
  });
});
