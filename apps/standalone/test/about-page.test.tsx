import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { ThemeProvider } from "@markiro/ui";

import { createKeyboardWedgeSource } from "../src/floor/scan-source.js";
import type { HostStatus } from "../src/host/protocol.js";
import { PROTOCOL_VERSION } from "../src/host/protocol.js";
import { officeUpdateStatusSchema } from "../src/host/distribution.js";
import { usageStatsSchema } from "../src/host/usage-stats.js";
import { ExternalLinkError, type AboutApi } from "../src/office/info/about-api.js";
import { AboutProvider } from "../src/office/info/about-context.js";
import { AboutPage } from "../src/office/info/AboutPage.js";
import { ABOUT_SECTIONS } from "../src/office/info/sections.js";
import { OfficeFilesProvider } from "../src/office/exports/office-files-context.js";
import { OfficeLinkProvider } from "../src/office/office-link.js";
import { createOfficeQueryClient } from "../src/office/office-query.js";
import { OfficeSessionProvider } from "../src/office/office-session.js";
import { listenOfficeScans } from "../src/office/search/office-scan.js";
import { fakeOfficeFiles, type FakeOfficeFiles } from "./support/office-files.js";
import { DEVICE_STATUS, HOST_ID, observation } from "./support/fixtures.js";
import { fakeOfficeSession, renderOffice, TECHNOLOGIST } from "./support/office.js";

type FakeAbout = { [K in keyof AboutApi]: Mock<NonNullable<AboutApi[K]>> };

function fakeAbout(overrides: Partial<FakeAbout> = {}): FakeAbout {
  return {
    appVersion: vi.fn<AboutApi["appVersion"]>(async () => "0.1.0"),
    installRole: vi.fn<AboutApi["installRole"]>(async () => "host"),
    pairing: vi.fn<AboutApi["pairing"]>(async () => DEVICE_STATUS),
    hello: vi.fn<AboutApi["hello"]>(async () => observation(true)),
    system: vi.fn<AboutApi["system"]>(async () => ({
      os: "Windows 11",
      arch: "x64",
      webview: "WebView2 130.0.2849.80",
    })),
    openLink: vi.fn<AboutApi["openLink"]>(async () => undefined),
    ...overrides,
  };
}

const ONLINE: HostStatus = { state: "online", lastContactAt: 1, lastError: null, seq: 1 };

function renderAbout(
  about: FakeAbout,
  files: FakeOfficeFiles = fakeOfficeFiles(),
  link: HostStatus | null = ONLINE,
  path = "/",
) {
  const session = fakeOfficeSession();
  const view = render(
    <ThemeProvider defaultTheme="dark">
      <QueryClientProvider client={createOfficeQueryClient()}>
        <OfficeSessionProvider value={session}>
          <OfficeLinkProvider value={{ status: link, sync: null }}>
            <OfficeFilesProvider value={files}>
              <AboutProvider value={about}>
                {/* «Лицензия» links to the organization's profile (plan ЛЦ-3). */}
                <MemoryRouter initialEntries={[path]}>
                  <AboutPage />
                </MemoryRouter>
              </AboutProvider>
            </OfficeFilesProvider>
          </OfficeLinkProvider>
        </OfficeSessionProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return { session, files, ...view };
}

function card(title: string): HTMLElement {
  const heading = screen.getByRole("heading", { name: title, level: 2 });
  const found = heading.closest(".mk-card");
  if (!(found instanceof HTMLElement)) throw new Error(`no card ${title}`);
  return found;
}

/** The text a term's description holds, in a card's definition grid. */
function described(within_: HTMLElement, term: string): string {
  const dt = within(within_).getByText(term, { selector: "dt" });
  return dt.nextElementSibling?.textContent ?? "";
}

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

describe("Информация", () => {
  it.each(["/about", "/about#%E0", "/about#missing", "/about#%70rogram"])(
    "shows only the program at %s",
    async (path) => {
      renderAbout(fakeAbout(), fakeOfficeFiles(), ONLINE, path);
      await screen.findByRole("heading", { name: "О программе", level: 2 });
      expect(screen.queryByRole("heading", { name: "Лицензия", level: 2 })).toBeNull();
      expect(
        screen.getAllByRole("link", { current: "location" }).map((link) => link.textContent),
      ).toEqual(["О программе"]);
    },
  );
  it("opens only the update section from its deep link", async () => {
    renderAbout(fakeAbout(), fakeOfficeFiles(), ONLINE, "/about#update");
    expect(await screen.findByRole("heading", { name: "Обновление", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "О программе", level: 2 })).toBeNull();
    expect(document.activeElement).toBe(document.getElementById("update"));
  });

  it("shows the program, the host, the protocol, the role and the system", async () => {
    renderAbout(fakeAbout());
    await screen.findByRole("heading", { name: "Информация", level: 1 });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    const program = card("О программе");
    expect(described(program, "Продукт")).toBe("Markiro Автоном");
    expect(described(program, "Версия приложения")).toBe("0.1.0");
    expect(described(program, "Версия хоста")).toBe("0.1.0");
    expect(described(program, "Версия протокола")).toBe(
      `${PROTOCOL_VERSION} (хост: ${PROTOCOL_VERSION}, не ниже 1)`,
    );
    expect(described(program, "Роль этого компьютера")).toBe("Хост и станция");
    expect(described(program, "Система")).toBe("Windows 11, x64, WebView2 130.0.2849.80");
  });

  it("says so when the host does not answer, and when the role cannot be read", async () => {
    const about = fakeAbout({
      hello: vi.fn<AboutApi["hello"]>(async () => {
        throw new Error("unreachable");
      }),
      installRole: vi.fn<AboutApi["installRole"]>(async () => {
        throw new Error("no shell");
      }),
      appVersion: vi.fn<AboutApi["appVersion"]>(async () => {
        throw new Error("no shell");
      }),
    });
    renderAbout(about);
    await screen.findByText("хост не отвечает");
    const program = card("О программе");
    expect(described(program, "Версия приложения")).toBe("неизвестно");
    expect(described(program, "Версия протокола")).toBe(String(PROTOCOL_VERSION));
    expect(described(program, "Роль этого компьютера")).toBe("не удалось определить");
  });

  it("asks the host the pairing names, else the one on this computer", async () => {
    const about = fakeAbout({ pairing: vi.fn<AboutApi["pairing"]>(async () => null) });
    renderAbout(about);
    await screen.findByText("Markiro Автоном");
    await waitFor(() => expect(about.hello).toHaveBeenCalledWith("https://127.0.0.1:45710"));
    const paired = fakeAbout({
      pairing: vi.fn<AboutApi["pairing"]>(async () => ({
        ...DEVICE_STATUS,
        hostAddress: "https://192.168.0.7:45710",
      })),
    });
    renderAbout(paired);
    await waitFor(() => expect(paired.hello).toHaveBeenCalledWith("https://192.168.0.7:45710"));
  });

  it("shows the license the host computed in its section, no longer a placeholder", async () => {
    const { session } = renderAbout(fakeAbout(), fakeOfficeFiles(), ONLINE, "/about#license");
    const license = card("Лицензия");
    expect(await within(license).findByText("Действует")).toBeTruthy();
    expect(within(license).queryByText("Лицензирование ещё не подключено")).toBeNull();
    expect(session.api.getLicense).toHaveBeenCalled();
    expect(within(license).queryAllByRole("textbox")).toHaveLength(0);
  });

  it("shows exactly the two support addresses and nothing else, and opens mail through the shell", async () => {
    const about = fakeAbout();
    renderAbout(about, fakeOfficeFiles(), ONLINE, "/about#contacts");
    const contacts = card("Контакты и поддержка");
    expect(described(contacts, "Почта поддержки")).toBe("hello@v-b.tech");
    expect(described(contacts, "Запасной адрес")).toBe("vladislav.bogatyrev@gmail.com");
    // Nothing else is rendered: two rows, two buttons, no links, no vendor, requisites, phone, hours or site.
    expect(contacts.querySelectorAll("dt")).toHaveLength(2);
    expect(within(contacts).getAllByRole("button")).toHaveLength(2);
    expect(within(contacts).queryAllByRole("link")).toHaveLength(0);
    expect(contacts.textContent).not.toMatch(
      /ИП |ИНН|ОГРНИП|телефон|режим работы|часы работы|\+7|markiro\.app|сайт/i,
    );
    fireEvent.click(within(contacts).getByRole("button", { name: "Написать на hello@v-b.tech" }));
    expect(about.openLink).toHaveBeenLastCalledWith("mailto:hello@v-b.tech");
    fireEvent.click(
      within(contacts).getByRole("button", {
        name: "Написать на vladislav.bogatyrev@gmail.com",
      }),
    );
    expect(about.openLink).toHaveBeenLastCalledWith("mailto:vladislav.bogatyrev@gmail.com");
  });

  it("tells the person to write by hand to either address when the shell cannot open a link", async () => {
    const about = fakeAbout({
      openLink: vi.fn<AboutApi["openLink"]>(async () => {
        throw new ExternalLinkError("launch", "x");
      }),
    });
    renderAbout(about, fakeOfficeFiles(), ONLINE, "/about#contacts");
    fireEvent.click(screen.getByRole("button", { name: "Написать на hello@v-b.tech" }));
    expect(
      await screen.findByText(
        "Не удалось открыть почтовую программу. Напишите вручную на hello@v-b.tech или на vladislav.bogatyrev@gmail.com.",
      ),
    ).toBeTruthy();
  });

  it("shows a private preview before copying exactly the reviewed report on request", async () => {
    const about = fakeAbout();
    const { session } = renderAbout(about, fakeOfficeFiles(), ONLINE, "/about#support");
    session.api.getUsageStats.mockResolvedValue(
      usageStatsSchema.parse(
        JSON.parse(readFileSync(join(__dirname, "../proto/fixtures/usage-stats.json"), "utf8")),
      ),
    );
    expect(screen.queryByRole("button", { name: "Скопировать отчёт" })).toBeNull();
    expect(screen.getByText(/полный идентификатор хоста/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Сформировать отчёт" }));
    const shown = await screen.findByRole("textbox", { name: "Сведения для поддержки" });
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Скопировать отчёт" }));
    await screen.findByText("Сведения скопированы в буфер обмена.");
    const text = writeText.mock.calls[0]?.[0] ?? "";
    expect(text).toContain("Версия приложения: 0.1.0");
    expect(text).toContain("Версия хоста: 0.1.0");
    expect(text).toContain("Роль компьютера: Хост и станция");
    expect(text).toContain("Хост отвечает: да");
    expect(text).toContain("Связь с хостом: на связи");
    expect(text).toContain("Хост: id 3f1c2d4e");
    expect(text).not.toContain(DEVICE_STATUS.hostAddress);
    expect(text).toContain("Нет данных об очередях на этом компьютере.");
    expect(text).toContain("Последняя копия (UTC): 2026-10-09T14:00:00.000Z");
    // The license is a block of its own after the base text (plan ЛЦ-3), read through the session.
    expect(text).toContain("\r\nЛицензия\r\nСостояние: Действует (active)\r\n");
    expect(text).not.toContain("Лицензирование ещё не подключено");
    expect(text).not.toContain("7707083893");
    expect(session.api.getLicense).toHaveBeenCalled();
    expect(text).not.toContain(HOST_ID);
    expect(text).not.toContain(DEVICE_STATUS.fingerprint);
    expect(session.api.getBackups).toHaveBeenCalled();
    // The usage statistics are asked of the host at the click; this build carries the owner's
    // public support key, so the text holds the counts only as one opaque token.
    expect(session.api.getUsageStats).toHaveBeenCalledTimes(1);
    expect(text).toContain("Данные для анализа\r\nЗашифрованные данные\r\nMKS1.");
    expect(text).not.toContain("Статистика");
    expect(text).not.toContain("Отсутствуют");
    expect(text).toMatch(/MKS1\.sup-d11c3182\.[A-Za-z0-9_-]+/u);
    // A text field keeps line breaks as LF; the copy and the file keep the CRLF of the text.
    expect((shown as HTMLTextAreaElement).value).toBe(text.replaceAll("\r\n", "\n"));
    expect(about.openLink).not.toHaveBeenCalled();
  });

  it("invalidates the preview on changing disclosure and never copies names after opting out", async () => {
    const about = fakeAbout({
      pairing: vi.fn(async () => ({
        ...DEVICE_STATUS,
        hostAddress: "https://secret-host.test:45710",
      })),
    });
    const { session, files } = renderAbout(about, fakeOfficeFiles(), ONLINE, "/about#support");
    const status = officeUpdateStatusSchema.parse(
      JSON.parse(
        readFileSync(join(__dirname, "../proto/fixtures/office-update-status.json"), "utf8"),
      ),
    );
    session.api.getUpdateStatus.mockResolvedValue({
      ...status,
      devices: status.devices.map((device) => ({ ...device, name: "Скрытый станок" })),
    });
    const checkbox = await screen.findByRole("checkbox", {
      name: "Добавить адрес хоста и имена устройств",
    });
    const build = screen.getByRole("button", { name: "Сформировать отчёт" });
    const preview = async () => {
      fireEvent.click(build);
      const text = await screen.findByRole("textbox", { name: "Сведения для поддержки" });
      if (!(text instanceof HTMLTextAreaElement)) throw new Error("Missing report preview");
      return text.value;
    };
    expect(await preview()).not.toMatch(/secret-host|Скрытый станок/);
    fireEvent.click(checkbox);
    expect(screen.queryByRole("button", { name: "Скопировать отчёт" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Сохранить в файл" })).toBeNull();
    const disclosed = await preview();
    expect(disclosed).toContain("https://secret-host.test:45710");
    expect(disclosed).toContain("Скрытый станок");
    fireEvent.click(checkbox);
    expect(screen.queryByRole("textbox", { name: "Сведения для поддержки" })).toBeNull();
    const hidden = await preview();
    expect(hidden).not.toMatch(/secret-host|Скрытый станок/);
    expect(files.save).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Скопировать отчёт" }));
    await screen.findByText("Сведения скопированы в буфер обмена.");
    expect(writeText).toHaveBeenCalledExactlyOnceWith(hidden.replaceAll("\n", "\r\n"));
  });

  it("keeps Space and Enter on disclosure and preview controls out of global barcode search", async () => {
    renderAbout(fakeAbout(), fakeOfficeFiles(), ONLINE, "/about#support");
    const checkbox = await screen.findByRole("checkbox", {
      name: "Добавить адрес хоста и имена устройств",
    });
    const build = screen.getByRole("button", { name: "Сформировать отчёт" });
    const search = vi.fn();
    const stop = listenOfficeScans(createKeyboardWedgeSource(), search);
    try {
      checkbox.focus();
      fireEvent.keyDown(checkbox, { key: " " });
      fireEvent.keyUp(checkbox, { key: " " });
      build.focus();
      expect(fireEvent.keyDown(build, { key: "Enter" })).toBe(true);
      fireEvent.click(build);
      const copy = await screen.findByRole("button", { name: "Скопировать отчёт" });
      const save = screen.getByRole("button", { name: "Сохранить в файл" });
      copy.focus();
      fireEvent.keyDown(copy, { key: " " });
      fireEvent.keyUp(copy, { key: " " });
      save.focus();
      expect(fireEvent.keyDown(save, { key: "Enter" })).toBe(true);
      expect(search).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("keeps the text on screen to copy by hand when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    renderAbout(fakeAbout(), fakeOfficeFiles(), ONLINE, "/about#support");
    fireEvent.click(await screen.findByRole("button", { name: "Сформировать отчёт" }));
    fireEvent.click(await screen.findByRole("button", { name: "Скопировать отчёт" }));
    await screen.findByText(/Не удалось скопировать в буфер обмена/);
    expect(screen.getByRole("textbox", { name: "Сведения для поддержки" })).toBeTruthy();
  });

  it("only reads local queue aggregates for a paired station, and reports an unavailable database without inventing zeros", async () => {
    const readQueues = vi
      .fn<NonNullable<AboutApi["readQueues"]>>()
      .mockResolvedValueOnce([
        { kind: "facts", pending: 2, oldest: new Date(Date.now() - 12 * 60_000).toISOString() },
        { kind: "reprints", pending: 0, oldest: null },
        { kind: "pallets", pending: 1, oldest: new Date().toISOString() },
      ])
      .mockRejectedValueOnce(new Error("private-path"));
    const about = fakeAbout({ readQueues });
    renderAbout(about, fakeOfficeFiles(), ONLINE, "/about#support");
    const build = await screen.findByRole("button", { name: "Сформировать отчёт" });
    const preview = async () => {
      fireEvent.click(build);
      const text = await screen.findByRole("textbox", { name: "Сведения для поддержки" });
      if (!(text instanceof HTMLTextAreaElement)) throw new Error("Missing report preview");
      return text.value;
    };
    expect(readQueues).not.toHaveBeenCalled();
    const shown = await preview();
    expect(readQueues).toHaveBeenCalledExactlyOnceWith({
      hostId: HOST_ID,
      deviceId: DEVICE_STATUS.deviceId,
    });
    expect(shown).toContain("События смен: 2, возраст старейшей записи 12 мин");
    expect(shown).toContain("Складская перепечатка: 0");
    expect(shown).toContain("Сборка палет: 1, возраст старейшей записи меньше минуты");
    expect(shown).not.toContain(DEVICE_STATUS.deviceId);
    const missing = await preview();
    expect(missing).toContain("Нет данных об очередях на этом компьютере.");
    expect(missing).not.toMatch(/Складская перепечатка: 0|private-path/);
    about.pairing.mockResolvedValueOnce(null);
    expect(await preview()).toContain("Нет данных об очередях на этом компьютере.");
    about.pairing.mockResolvedValueOnce({ ...DEVICE_STATUS, kind: "office" });
    expect(await preview()).toContain("Нет данных об очередях на этом компьютере.");
    expect(readQueues).toHaveBeenCalledTimes(2);
  });

  it("saves the text into a file through the office's files and shows the folder", async () => {
    const files = fakeOfficeFiles();
    renderAbout(fakeAbout(), files, ONLINE, "/about#support");
    fireEvent.click(await screen.findByRole("button", { name: "Сформировать отчёт" }));
    fireEvent.click(await screen.findByRole("button", { name: "Сохранить в файл" }));
    await screen.findByText(/Файл сохранён: /);
    expect(files.save).toHaveBeenCalledTimes(1);
    const [segments, saved] = files.save.mock.calls[0]!;
    expect(segments).toEqual(["Выгрузки", "Сведения для поддержки"]);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.name).toMatch(/^markiro-support-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.txt$/);
    const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(saved[0]!.bytes);
    expect(body.startsWith("﻿Markiro Автоном — сведения для поддержки")).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    const preview = screen.getByRole("textbox", { name: "Сведения для поддержки" });
    if (!(preview instanceof HTMLTextAreaElement)) throw new Error("Missing report preview");
    expect(body).toBe("\uFEFF" + preview.value.replaceAll("\n", "\r\n"));
    fireEvent.click(screen.getByRole("button", { name: "Показать папку" }));
    expect(files.open).toHaveBeenCalledWith(["Выгрузки", "Сведения для поддержки"]);
  });

  it("says when the file could not be saved", async () => {
    const files = fakeOfficeFiles();
    files.save.mockRejectedValue(new Error("disk full"));
    renderAbout(fakeAbout(), files, ONLINE, "/about#support");
    fireEvent.click(await screen.findByRole("button", { name: "Сформировать отчёт" }));
    fireEvent.click(await screen.findByRole("button", { name: "Сохранить в файл" }));
    await screen.findByText(/Не удалось сохранить файл/);
  });

  it("opens a letter with no body for «Написать в поддержку»: the text is never in the link", async () => {
    const about = fakeAbout();
    renderAbout(about, fakeOfficeFiles(), ONLINE, "/about#support");
    fireEvent.click(await screen.findByRole("button", { name: "Сформировать отчёт" }));
    await screen.findByRole("textbox", { name: "Сведения для поддержки" });
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Написать в поддержку" }));
    expect(about.openLink).toHaveBeenCalledWith("mailto:hello@v-b.tech");
  });

  it("has a table of contents of links to the sections' anchors, in the order of the registry", async () => {
    renderAbout(fakeAbout());
    const toc = await screen.findByRole("navigation", { name: "Разделы страницы" });
    const links = within(toc).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "О программе",
      "Лицензия",
      "Обновление",
      "Контакты и поддержка",
      "Сведения для поддержки",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/#program",
      "/#license",
      "/#update",
      "/#contacts",
      "/#support",
    ]);
    for (const id of ["program", "license", "update", "contacts", "support"]) {
      expect(document.getElementById(id)).not.toBeNull();
    }
    expect(ABOUT_SECTIONS.map((section) => section.id)).toEqual([
      "program",
      "license",
      "update",
      "contacts",
      "support",
    ]);
    // «Обновление» comes right after «Лицензия» for both roles (spec §9.1).
    const update = ABOUT_SECTIONS.find((section) => section.id === "update");
    expect(update?.titleKey).toBe("office.about.update.title");
    expect(update?.roles).toEqual(["admin", "technologist"]);
  });

  it("updates the current section and moves keyboard focus when an outline link is followed", async () => {
    renderAbout(fakeAbout(), fakeOfficeFiles(), ONLINE, "/about");
    const toc = await screen.findByRole("navigation", { name: "Разделы страницы" });
    expect(
      within(toc).getByRole("link", { name: "О программе" }).getAttribute("aria-current"),
    ).toBe("location");
    const license = within(toc).getByRole("link", { name: "Лицензия" });
    fireEvent.click(license);
    await waitFor(() => expect(license.getAttribute("aria-current")).toBe("location"));
    expect(document.activeElement).toBe(document.getElementById("license"));

    const program = within(toc).getByRole("link", { name: "О программе" });
    fireEvent.click(program);
    await waitFor(() => expect(program.getAttribute("aria-current")).toBe("location"));
    expect(license.hasAttribute("aria-current")).toBe(false);
    expect(document.activeElement).toBe(document.getElementById("program"));
    expect(screen.queryByRole("heading", { name: "Лицензия", level: 2 })).toBeNull();
    expect(screen.getByRole("heading", { name: "О программе", level: 2 })).toBeTruthy();
    fireEvent.click(within(toc).getByRole("link", { name: "Обновление" }));
    expect(await screen.findByRole("heading", { name: "Обновление", level: 2 })).toBeTruthy();
  });

  it("is a page of the office's «Сервис» for both roles, and works without the shell", async () => {
    for (const user of [undefined, TECHNOLOGIST]) {
      const session = fakeOfficeSession(user === undefined ? {} : { user });
      const { unmount } = renderOffice(session);
      const nav = await screen.findByRole("navigation", { name: "Разделы офиса" });
      const item = within(nav).getByRole("link", { name: "Информация" });
      fireEvent.click(item);
      await screen.findByRole("heading", { name: "Информация", level: 1 });
      // No Tauri here: every part falls back to «неизвестно» and the page still stands.
      await screen.findByText("хост не отвечает");
      expect(screen.queryByRole("heading", { name: "Контакты и поддержка", level: 2 })).toBeNull();
      fireEvent.click(screen.getByRole("link", { name: "Контакты и поддержка" }));
      expect(
        await screen.findByRole("heading", { name: "Контакты и поддержка", level: 2 }),
      ).toBeTruthy();
      unmount();
    }
  });
});
