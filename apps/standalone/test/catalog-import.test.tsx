import { gs1CheckDigit } from "@markiro/domain";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ThemeProvider } from "@markiro/ui";
import { Office } from "../src/office/Office.js";
import { encodePhoto } from "../src/office/products/photo-encode.js";
import { chooseValue } from "./support/select.js";
import type * as PhotoEncode from "../src/office/products/photo-encode.js";
import { proposal } from "../src/office/products/catalog-import.js";
import fixture from "../proto/fixtures/office-product.json";
import {
  officeProductSchema,
  type OfficeProduct,
  type ProductGroup,
} from "../src/host/protocol.js";
import { saveChzConnection } from "../src/office/chz/connection.js";
import { ACTIVE_LICENSE, WITHOUT_CHZ } from "./support/license.js";
import {
  fakeOfficeSession,
  renderOffice,
  quietLabelRendering,
  ORG_PROFILE,
  TECHNOLOGIST,
} from "./support/office.js";

vi.mock("../src/office/products/photo-encode.js", async (importOriginal) => ({
  ...(await importOriginal<typeof PhotoEncode>()),
  encodePhoto: vi.fn(async () => ({
    width: 1,
    height: 1,
    mediaType: "image/jpeg",
    dataBase64: "/9j/",
  })),
}));

const milk = officeProductSchema.parse(fixture);
const gtin = "04607001234562";
const card = {
  name: "Кефир",
  status: "published",
  group: 8,
  brand: "Луг",
  canIssue: true,
  canIntroduce: false,
};
const invoke = vi.fn<(command: string, args: unknown) => Promise<unknown>>();

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  vi.unstubAllGlobals();
  invoke.mockReset();
});

async function openSession(
  products: OfficeProduct[] = [milk],
  admin = true,
  pendingGroups?: Promise<ProductGroup[]>,
) {
  const session = fakeOfficeSession(admin ? {} : { user: TECHNOLOGIST });
  saveChzConnection("markiro.standalone.chz.local." + session.user.id, {
    environment: "sandbox",
    thumbprint: "CB017E101EDCBA9876543210EFABCD123456ABCD",
    usePowerOfAttorney: false,
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const api = session.api;
  api.listProducts.mockResolvedValue(products);
  api.listProductGroups.mockReturnValue(
    pendingGroups ??
      Promise.resolve([
        { code: 8, alias: "milk", name: "Молочная продукция" },
        { code: 15, alias: "beer", name: "Пиво" },
        { code: 35, alias: "chemistry", name: "Косметика" },
      ]),
  );
  api.listTemplates.mockResolvedValue([]);
  api.listCounterparties.mockResolvedValue([]);
  api.getOrg.mockResolvedValue(ORG_PROFILE);
  const view = renderOffice(session);
  fireEvent.click(await screen.findByRole("link", { name: "Товары" }));
  await screen.findByRole("button", { name: "Добавить товар" });
  if (admin && !pendingGroups) {
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Импорт из ЧЗ" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  }
  return { api, session, view };
}
async function open(...args: Parameters<typeof openSession>) {
  return (await openSession(...args)).api;
}

it("stops catalog lookups on a license change and reuses the saved connection after renewal", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { api, session, view } = await openSession();
  api.runChzCodeCheck.mockResolvedValue(false);
  const revision = (hostRevision: number) =>
    view.rerender(
      <ThemeProvider defaultTheme="dark">
        <Office session={session} labels={quietLabelRendering()} hostRevision={hostRevision} />
      </ThemeProvider>,
    );
  api.getLicense.mockResolvedValue(WITHOUT_CHZ);
  revision(1);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Импорт из ЧЗ" })).toBeNull());
  expect(screen.getByRole("link", { name: "Лицензия" }).getAttribute("href")).toBe(
    "/about#license",
  );
  api.runChzCodeCheck.mockClear();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(api.runChzCodeCheck).not.toHaveBeenCalled();
  click("Добавить товар");
  enter("GTIN", gtin);
  expect(within(screen.getByRole("dialog")).getByRole("link", { name: "Лицензия" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Загрузить из ЧЗ" })).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  api.getLicense.mockResolvedValue(ACTIVE_LICENSE);
  revision(2);
  expect(await screen.findByRole("button", { name: "Загрузить из ЧЗ" })).toBeTruthy();
  expect(screen.getByLabelText("GTIN")).toHaveProperty("value", gtin);
  invoke.mockResolvedValue([{ gtin, card }]);
  click("Загрузить из ЧЗ");
  await screen.findByText("Луг");
  expect(invoke).toHaveBeenCalledWith(
    "chz_catalog_import",
    expect.objectContaining({
      gtins: [gtin],
      environment: "sandbox",
      thumbprint: "CB017E101EDCBA9876543210EFABCD123456ABCD",
    }),
    undefined,
  );
});

it("offers a license retry on the products page without enabling import early", async () => {
  const { api, session, view } = await openSession();
  api.getLicense.mockRejectedValueOnce(new Error("offline"));
  view.rerender(
    <ThemeProvider defaultTheme="dark">
      <Office session={session} labels={quietLabelRendering()} hostRevision={1} />
    </ThemeProvider>,
  );
  const retry = await screen.findByRole("button", { name: "Повторить" });
  expect(screen.queryByRole("button", { name: "Импорт из ЧЗ" })).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByRole("button", { name: "Импорт из ЧЗ" })).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

it("waits for the local product groups before enabling bulk import", async () => {
  let load: (groups: ProductGroup[]) => void = () => undefined;
  const pending = new Promise<ProductGroup[]>((resolve) => {
    load = resolve;
  });
  await open([milk], true, pending);
  await screen.findByRole("button", { name: "Изменить товар «" + milk.name + "»" });
  const button = screen.getByRole("button", { name: "Импорт из ЧЗ" });
  expect(button).toHaveProperty("disabled", true);
  await act(async () => load([{ code: 8, alias: "milk", name: "Молочная продукция" }]));
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
});

it.each([false, true])(
  "drops only the imported photo when the GTIN changes (set=%s)",
  async (set) => {
    const api = await open([{ ...milk, chzProductGroupCode: 35 }]);
    const label = set ? "GTIN набора" : "GTIN";
    const next = "04006381333931";
    invoke
      .mockResolvedValueOnce([
        {
          gtin,
          card: {
            ...card,
            group: 35,
            photo: "https://национальный-каталог.рф/i/med/test.jpg",
            isSet: set,
            composition: set ? [{ gtin: milk.gtin14, quantity: 2 }] : [],
          },
        },
      ])
      .mockResolvedValueOnce({ mediaType: "image/jpeg", dataBase64: "/9j/" });
    api.createProduct.mockResolvedValueOnce({ ...milk, gtin14: next });
    click(set ? "Добавить набор" : "Добавить товар");
    enter(label, gtin);
    expect(screen.getByText("Тестовый контур").classList).toContain("mk-badge--warn");
    click("Загрузить из ЧЗ");
    await screen.findByRole("checkbox", { name: "Добавить фото" });
    click("Заполнить карточку");
    enter(label, gtin.slice(1));
    expect(screen.getByRole("button", { name: "Удалить фото" })).toBeTruthy();
    enter(label, next);
    expect(screen.queryByRole("button", { name: "Удалить фото" })).toBeNull();
    click(set ? "Сохранить" : "Добавить");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.createProduct).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ gtin14: next }),
    );
    expect(api.putProductPhoto).not.toHaveBeenCalled();
  },
);

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it("previews the canonical GTIN and only creates the product on save", async () => {
  const api = await open();
  api.createProduct.mockResolvedValue({ ...milk, gtin14: gtin, name: card.name });
  invoke.mockResolvedValue([
    {
      gtin,
      card: {
        ...card,
        attributes: [
          { name: "ТН ВЭД ЕАЭС", value: "0401 201 100" },
          { name: "Срок годности", value: "7", unit: "сут" },
          { id: 23557, name: "Декларация о соответствии", value: "D-17:::2024-02-29" },
        ],
      },
    },
  ]);
  click("Добавить товар");
  enter("GTIN", gtin.slice(1));
  click("Загрузить из ЧЗ");
  await screen.findByText("Луг");
  expect(invoke).toHaveBeenCalledWith(
    "chz_catalog_import",
    expect.objectContaining({ gtins: [gtin], environment: "sandbox" }),
    undefined,
  );
  click("Заполнить карточку");
  expect(screen.getByLabelText("Название")).toHaveProperty("value", card.name);
  expect(api.createProduct).not.toHaveBeenCalled();
  click("Добавить");
  await waitFor(() =>
    expect(api.createProduct).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        gtin14: gtin,
        name: card.name,
        chzProductGroupCode: 8,
        chzProduction: { tnved: "0401201100" },
        shelfLifeDays: 7,
        chzCertificate: { kind: "CONFORMITY_DECLARATION", number: "D-17", date: "2024-02-29" },
        boxCapacity: null,
        palletBoxCapacity: null,
      }),
    ),
  );
});

it("applies only the checked difference and preserves the local revision, printing and packing", async () => {
  const api = await open([milk]);
  api.updateProduct.mockResolvedValue({ ...milk, name: card.name });
  invoke.mockResolvedValue([{ gtin: milk.gtin14, card: { ...card, group: 15 } }]);
  fireEvent.click(
    await screen.findByRole("button", { name: "Изменить товар «" + milk.name + "»" }),
  );
  expect(screen.getByText("Тестовый контур").classList).toContain("mk-badge--warn");
  click("Обновить из ЧЗ");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Перенести название" }));
  expect(screen.getByText("Тестовый контур").classList).toContain("mk-badge--warn");
  click("Применить выбранное");
  expect(api.updateProduct).not.toHaveBeenCalled();
  click("Сохранить");
  await waitFor(() =>
    expect(api.updateProduct).toHaveBeenCalledWith(
      expect.any(String),
      milk.id,
      expect.objectContaining({
        expectedRev: milk.rev,
        name: card.name,
        chzProductGroupCode: 8,
        boxCapacity: 12,
        palletBoxCapacity: 40,
        printName: milk.printName,
        defaultBoxTemplateId: milk.defaultBoxTemplateId,
        shelfLifeDays: 10,
      }),
    ),
  );
});

it("explains an unresolved GTIN without proposing an arbitrary product group", async () => {
  const api = await open();
  invoke.mockResolvedValue([{ gtin, card: { ...card, group: null } }]);
  click("Импорт из ЧЗ");
  enter("Список GTIN", gtin);
  click("Найти товары");
  const dialog = within(screen.getByRole("dialog"));
  await dialog.findByText("Кефир");
  expect(dialog.getByText(/Не удалось определить товарную группу по GTIN/u)).toBeTruthy();
  expect(dialog.queryByText("Молочная продукция")).toBeNull();
  expect(api.createProduct).not.toHaveBeenCalled();
});

it("filters existing, archived, invalid and repeated GTINs before lookup, then creates only selected rows", async () => {
  const other = "04006381333931";
  const api = await open([
    milk,
    { ...milk, id: "archived", gtin14: "00000012345670", archived: true },
  ]);
  api.createProduct.mockResolvedValue({ ...milk, gtin14: gtin, name: card.name });
  invoke.mockResolvedValue([
    { gtin, card },
    { gtin: other, card: { ...card, name: "Творог" } },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Импорт из ЧЗ" }));
  enter("Список GTIN", [milk.gtin14, "12345670", gtin, gtin.slice(1), "123", other].join("\n"));
  click("Найти товары");
  const dialog = within(screen.getByRole("dialog"));
  expect(screen.getByText("Тестовый контур").classList).toContain("mk-badge--warn");
  await dialog.findByText("Кефир");
  expect(screen.getByText("Тестовый контур").classList).toContain("mk-badge--warn");
  expect(invoke).toHaveBeenCalledWith(
    "chz_catalog_import",
    expect.objectContaining({ gtins: [gtin, other] }),
    undefined,
  );
  expect(dialog.getByText("Уже есть в товарах")).toBeTruthy();
  expect(dialog.getByText("В архиве Автонома")).toBeTruthy();
  expect(dialog.getByText("Повтор в списке")).toBeTruthy();
  expect(dialog.getByText("Некорректный GTIN")).toBeTruthy();
  fireEvent.click(dialog.getByRole("checkbox", { name: "Выбрать " + other }));
  click("Создать товары (1)");
  await waitFor(() => expect(api.createProduct).toHaveBeenCalledTimes(1));
  expect(api.createProduct).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ gtin14: gtin, name: card.name, chzProductGroupCode: 8 }),
  );
});

it("keeps the normal manual entry available to a technologist without opening the certificate", async () => {
  await open([milk], false);
  click("Добавить товар");
  enter("GTIN", gtin);
  expect(screen.queryByText("Загрузить из ЧЗ")).toBeNull();
  expect(screen.queryByText("Импорт из ЧЗ")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("discards a late reply when the barcode was replaced", async () => {
  const api = await open();
  let resolve: (value: unknown) => void = () => undefined;
  invoke.mockReturnValueOnce(
    new Promise<unknown>((done) => {
      resolve = done;
    }),
  );
  click("Добавить товар");
  enter("GTIN", gtin);
  click("Загрузить из ЧЗ");
  enter("GTIN", "04006381333931");
  await act(async () => resolve([{ gtin, card }]));
  expect(screen.queryByText("Заполнить карточку")).toBeNull();
  expect(screen.getByLabelText("Название")).toHaveProperty("value", "");
  expect(api.createProduct).not.toHaveBeenCalled();
});

it("keeps the first 25 matches available after the next request fails", async () => {
  await open();
  const codes = Array.from({ length: 26 }, (_, n) => {
    const prefix = String(4607001200000 + n);
    return prefix + gs1CheckDigit(prefix);
  });
  invoke.mockResolvedValueOnce([
    ...codes.slice(0, 25).map((gtin) => ({ gtin, card })),
    { gtin: codes[25], issue: "notLoaded", reason: "chz_rate_limit" },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Импорт из ЧЗ" }));
  enter("Список GTIN", codes.join(";"));
  click("Найти товары");
  await screen.findByText("Не удалось проверить. Повторите поиск.");
  expect(invoke.mock.calls.map(([, args]) => args)).toEqual([
    expect.objectContaining({ gtins: codes }),
  ]);
  expect(screen.getByRole("button", { name: "Создать товары (25)" })).toBeTruthy();
});

it("stops a batch when a create receipt was lost and does not retry confirmed rows", async () => {
  const api = await open();
  const gtins = [gtin, "04006381333931", "00000012345670"];
  api.createProduct
    .mockResolvedValueOnce({ ...milk, gtin14: gtin, name: card.name })
    .mockRejectedValueOnce(new Error("lost receipt"));
  invoke.mockResolvedValue(gtins.map((gtin) => ({ gtin, card })));
  fireEvent.click(await screen.findByRole("button", { name: "Импорт из ЧЗ" }));
  enter("Список GTIN", gtins.join(" "));
  click("Найти товары");
  fireEvent.click(await screen.findByRole("button", { name: "Создать товары (3)" }));
  await screen.findByText(/Результат сохранения неизвестен/u);
  expect(screen.getByText("Создано товаров 1 из 3.")).toBeTruthy();
  expect(api.createProduct).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: /Создать товары/u })).toBeNull();
});

it("stages an imported photo until the revisioned save and never sends it after a conflict", async () => {
  const api = await open();
  invoke
    .mockResolvedValueOnce([
      {
        gtin: milk.gtin14,
        card: { ...card, photo: "https://национальный-каталог.рф/i/med/test.jpg" },
      },
    ])
    .mockResolvedValueOnce({ mediaType: "image/jpeg", dataBase64: "/9j/" });
  api.updateProduct.mockRejectedValueOnce(new Error("conflict"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Изменить товар «" + milk.name + "»" }),
  );
  click("Обновить из ЧЗ");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Добавить фото" }));
  click("Применить выбранное");
  expect(api.putProductPhoto).not.toHaveBeenCalled();
  click("Сохранить");
  await waitFor(() => expect(api.updateProduct).toHaveBeenCalledTimes(1));
  expect(api.putProductPhoto).not.toHaveBeenCalled();
});

it("keeps a created product if its optional photo could not be downloaded", async () => {
  const api = await open();
  invoke
    .mockResolvedValueOnce([
      { gtin, card: { ...card, photo: "https://национальный-каталог.рф/i/med/test.jpg" } },
    ])
    .mockRejectedValueOnce({ code: "chz_unreachable" });
  api.createProduct.mockResolvedValueOnce({ ...milk, gtin14: gtin, name: card.name });
  fireEvent.click(await screen.findByRole("button", { name: "Импорт из ЧЗ" }));
  enter("Список GTIN", gtin);
  click("Найти товары");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Загрузить фото, если есть" }));
  click("Создать товары (1)");
  await screen.findByText(/Товар создан без фото/u);
  expect(api.createProduct).toHaveBeenCalledTimes(1);
  expect(api.putProductPhoto).not.toHaveBeenCalled();
});

it("accepts only a valid set recipe with locally active components from group 35", () => {
  const source = {
    ...card,
    group: 35,
    isSet: true,
    composition: [{ gtin: milk.gtin14.slice(1), quantity: 2 }],
    detailedStatuses: [],
    attributes: [],
    categories: [],
    isKit: false,
  };
  const item = { ...milk, chzProductGroupCode: 35 };
  const groups = [{ code: 35, alias: "chemistry", name: "Косметика" }];
  const result = proposal({ gtin, card: source }, groups, [item]);
  expect(result).toMatchObject({
    create: { setItems: [{ gtin14: item.gtin14, productName: item.name, quantity: 2 }] },
  });
  for (const unavailable of [milk, { ...item, archived: true }, { ...item, demo: true }]) {
    expect(proposal({ gtin, card: source }, groups, [unavailable])).toEqual({ issue: "recipe" });
  }
  expect(
    proposal(
      { gtin, card: { ...source, composition: [...source.composition, ...source.composition] } },
      groups,
      [item],
    ),
  ).toEqual({ issue: "recipe" });
});

it("keeps the import status available on reopening and stores no catalogue metadata in the status cache", async () => {
  await open();
  invoke.mockResolvedValueOnce([
    {
      gtin: milk.gtin14,
      card: {
        ...card,
        producer: "Частные данные",
        attributes: [{ name: "Тип", value: "Оптовый" }],
      },
    },
  ]);
  const edit = "Изменить товар «" + milk.name + "»";
  fireEvent.click(await screen.findByRole("button", { name: edit }));
  click("Обновить из ЧЗ");
  await screen.findByText("Частные данные");
  click("Отмена");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  click(edit);
  expect(await screen.findByText("Опубликована")).toBeTruthy();
  const saved = Object.keys(localStorage)
    .filter((key) => key.endsWith("." + milk.gtin14))
    .map((key) => localStorage.getItem(key));
  expect(saved).toHaveLength(1);
  expect(saved[0]).not.toContain("Частные данные");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("does not leave a published result on file after the same GTIN is no longer available", async () => {
  await open();
  invoke
    .mockResolvedValueOnce([{ gtin: milk.gtin14, card }])
    .mockResolvedValueOnce([{ gtin: milk.gtin14, issue: "missing" }]);
  const edit = "Изменить товар «" + milk.name + "»";
  fireEvent.click(await screen.findByRole("button", { name: edit }));
  click("Обновить из ЧЗ");
  await screen.findByText("Опубликована");
  click("Обновить из ЧЗ");
  await screen.findByText("В каталоге нет доступной карточки");
  click("Отмена");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  click(edit);
  expect(within(screen.getByRole("dialog")).getByText("Карточка недоступна")).toBeTruthy();
});

it("reports a mismatched reply as a catalogue error and never offers a different GTIN", async () => {
  const api = await open();
  invoke.mockResolvedValueOnce([{ gtin: milk.gtin14, card }]);
  click("Добавить товар");
  enter("GTIN", gtin);
  click("Загрузить из ЧЗ");
  expect(
    await screen.findByText("Не удалось проверить ответ Национального каталога. Повторите поиск."),
  ).toBeTruthy();
  expect(screen.queryByText("Заполнить карточку")).toBeNull();
  expect(api.createProduct).not.toHaveBeenCalled();
});

it.each([false, true])(
  "keeps a newer imported status when the previous manual check finishes last (failure=%s)",
  async (failure) => {
    await open();
    let finish: (value: unknown) => void = () => undefined;
    invoke
      .mockReturnValueOnce(
        new Promise<unknown>((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce([{ gtin: milk.gtin14, card }]);
    const edit = "Изменить товар «" + milk.name + "»";
    fireEvent.click(await screen.findByRole("button", { name: edit }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Проверить в ЧЗ" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    click("Проверить в ЧЗ");
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    click("Обновить из ЧЗ");
    await screen.findByText("Опубликована");
    await act(async () =>
      finish(
        failure
          ? Promise.reject({ code: "chz_unreachable" })
          : { ...card, status: "archived", detailedStatuses: ["archived"] },
      ),
    );
    click("Отмена");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    click(edit);
    expect(within(screen.getByRole("dialog")).getByText("Опубликована")).toBeTruthy();
    expect(screen.queryByText(/Честный знак не ответил/u)).toBeNull();
  },
);

it("keeps the confirmed product after the importing user loses admin rights and stops the queue", async () => {
  const { api, session, view } = await openSession();
  let finish: (product: OfficeProduct) => void = () => undefined;
  api.createProduct.mockReturnValueOnce(
    new Promise<OfficeProduct>((resolve) => {
      finish = resolve;
    }),
  );
  invoke.mockResolvedValueOnce([
    { gtin, card },
    { gtin: "04006381333931", card },
  ]);
  click("Импорт из ЧЗ");
  enter("Список GTIN", gtin + " 04006381333931");
  click("Найти товары");
  fireEvent.click(await screen.findByRole("button", { name: "Создать товары (2)" }));
  await waitFor(() => expect(api.createProduct).toHaveBeenCalledTimes(1));
  view.rerender(
    <ThemeProvider defaultTheme="dark">
      <Office
        session={{ ...session, user: { ...session.user, role: "technologist" } }}
        labels={quietLabelRendering()}
      />
    </ThemeProvider>,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () =>
    finish({
      ...milk,
      id: "fb199d6c-a50c-41b8-a4ac-af7705ebb82a",
      name: "Кефир импортированный",
      gtin14: gtin,
    }),
  );
  expect(await screen.findByText("Кефир импортированный")).toBeTruthy();
  expect(api.createProduct).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  "disables catalogue actions for the entire pending product save (set=%s)",
  async (set) => {
    const api = await open([{ ...milk, chzProductGroupCode: 35 }]);
    let finish: (product: OfficeProduct) => void = () => undefined;
    api.createProduct.mockReturnValueOnce(
      new Promise<OfficeProduct>((resolve) => {
        finish = resolve;
      }),
    );
    invoke.mockResolvedValueOnce([
      {
        gtin,
        card: {
          ...card,
          group: 35,
          isSet: set,
          composition: set ? [{ gtin: milk.gtin14, quantity: 1 }] : [],
        },
      },
    ]);
    click(set ? "Добавить набор" : "Добавить товар");
    enter(set ? "GTIN набора" : "GTIN", gtin);
    enter(set ? "Название набора" : "Название", "Местное название");
    if (set) {
      chooseValue("Товар из каталога", milk.gtin14);
      click("Добавить в состав");
    }
    click("Загрузить из ЧЗ");
    fireEvent.click(await screen.findByRole("checkbox", { name: "Перенести название" }));
    const apply = screen.getByRole("button", { name: "Заполнить карточку" });
    expect(apply).toHaveProperty("disabled", false);
    click(set ? "Сохранить" : "Добавить");
    await waitFor(() => expect(api.createProduct).toHaveBeenCalledTimes(1));
    expect(apply).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Загрузить из ЧЗ" })).toHaveProperty(
      "disabled",
      true,
    );
    await act(async () => finish({ ...milk, gtin14: gtin }));
  },
);

it("keeps the later catalogue photo when an earlier manual encode finishes last", async () => {
  const api = await open();
  invoke
    .mockResolvedValueOnce([
      { gtin, card: { ...card, photo: "https://национальный-каталог.рф/i/med/test.jpg" } },
    ])
    .mockResolvedValueOnce({ mediaType: "image/jpeg", dataBase64: "/9j/" });
  api.createProduct.mockResolvedValueOnce({ ...milk, gtin14: gtin });
  api.putProductPhoto.mockResolvedValueOnce({ photo: null });
  click("Добавить товар");
  enter("GTIN", gtin);
  click("Загрузить из ЧЗ");
  await screen.findByRole("checkbox", { name: "Добавить фото" });
  let finish: (photo: PhotoEncode.EncodedPhoto) => void = () => undefined;
  vi.mocked(encodePhoto).mockReturnValueOnce(
    new Promise<PhotoEncode.EncodedPhoto>((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.change(screen.getByTestId("file-drop-input"), {
    target: { files: [new File(["manual"], "manual.jpg", { type: "image/jpeg" })] },
  });
  click("Заполнить карточку");
  await act(async () =>
    finish({ width: 2, height: 1, mediaType: "image/jpeg", dataBase64: "bWFudWFs" }),
  );
  click("Добавить");
  await waitFor(() => expect(api.putProductPhoto).toHaveBeenCalledTimes(1));
  expect(api.putProductPhoto.mock.calls[0]?.[2].dataBase64).toBe("/9j/");
});

it("does not stage an imported photo until the previous manual upload has settled", async () => {
  const api = await open();
  api.getProductPhoto.mockResolvedValue({ photo: null });
  let finish: (value: { photo: null }) => void = () => undefined;
  api.putProductPhoto.mockReturnValueOnce(
    new Promise<{ photo: null }>((resolve) => {
      finish = resolve;
    }),
  );
  invoke
    .mockResolvedValueOnce([
      {
        gtin: milk.gtin14,
        card: { ...card, photo: "https://национальный-каталог.рф/i/med/test.jpg" },
      },
    ])
    .mockResolvedValueOnce({ mediaType: "image/jpeg", dataBase64: "/9j/" });
  fireEvent.click(
    await screen.findByRole("button", { name: "Изменить товар «" + milk.name + "»" }),
  );
  click("Обновить из ЧЗ");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Добавить фото" }));
  fireEvent.change(await screen.findByTestId("file-drop-input"), {
    target: {
      files: [new File([new Uint8Array([0xff, 0xd8])], "manual.jpg", { type: "image/jpeg" })],
    },
  });
  await waitFor(() => expect(api.putProductPhoto).toHaveBeenCalledTimes(1));
  const apply = screen.getByRole("button", { name: "Применить выбранное" });
  expect(apply).toHaveProperty("disabled", true);
  await act(async () => finish({ photo: null }));
  await waitFor(() => expect(apply).toHaveProperty("disabled", false));
  fireEvent.click(apply);
  expect(screen.getByRole("button", { name: "Удалить фото" })).toBeTruthy();
  expect(api.putProductPhoto).toHaveBeenCalledTimes(1);
});

it("keeps the import and its stop control on screen during sidebar navigation", async () => {
  const api = await open();
  const link = screen.getByRole("link", { name: "Смены" });
  let finish: (product: OfficeProduct) => void = () => undefined;
  api.createProduct.mockReturnValueOnce(
    new Promise<OfficeProduct>((resolve) => {
      finish = resolve;
    }),
  );
  invoke.mockResolvedValueOnce([
    { gtin, card },
    { gtin: "04006381333931", card },
  ]);
  click("Импорт из ЧЗ");
  enter("Список GTIN", gtin + " 04006381333931");
  click("Найти товары");
  fireEvent.click(await screen.findByRole("button", { name: "Создать товары (2)" }));
  await waitFor(() => expect(api.createProduct).toHaveBeenCalledTimes(1));
  await act(async () => {
    fireEvent.click(link);
  });
  click("Остановить после текущего товара");
  await act(async () => finish({ ...milk, name: card.name, gtin14: gtin }));
  expect(await screen.findByText("Создано товаров 1 из 2.")).toBeTruthy();
  expect(api.createProduct).toHaveBeenCalledTimes(1);
});

it("allows stopping after the current product without submitting the rest", async () => {
  const api = await open();
  const other = "04006381333931";
  invoke.mockResolvedValueOnce([
    { gtin, card },
    { gtin: other, card },
  ]);
  let finish: (product: OfficeProduct) => void = () => undefined;
  api.createProduct.mockReturnValueOnce(
    new Promise<OfficeProduct>((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Импорт из ЧЗ" }));
  enter("Список GTIN", [gtin, other].join(" "));
  click("Найти товары");
  fireEvent.click(await screen.findByRole("button", { name: "Создать товары (2)" }));
  click("Остановить после текущего товара");
  await act(async () => finish({ ...milk, name: card.name, gtin14: gtin }));
  expect(await screen.findByText("Создано товаров 1 из 2.")).toBeTruthy();
  expect(api.createProduct).toHaveBeenCalledTimes(1);
});

it("does not choose between permits, guess units or turn a short classification into a TN VED", () => {
  const data = proposal(
    {
      gtin,
      card: {
        ...card,
        group: 15,
        isSet: false,
        isKit: false,
        composition: [],
        categories: [],
        detailedStatuses: [],
        attributes: [
          { name: "Срок годности", value: "12", unit: "мес" },
          { name: "Объёмная доля этилового спирта", value: "4,7", unit: "%" },
          { name: "ТН ВЭД ЕАЭС", value: "2203" },
        ],
      },
    },
    [{ code: 15, name: "Пиво", alias: "beer" }],
    [],
  );
  expect(data.create).toMatchObject({
    chzProduction: { alcoholVolume: "4.7" },
    shelfLifeDays: null,
  });
  const mixed = proposal(
    {
      gtin,
      card: {
        ...card,
        isSet: false,
        isKit: false,
        composition: [],
        categories: [],
        detailedStatuses: [],
        attributes: [
          { name: "ТН ВЭД ЕАЭС", value: "0401" },
          { name: "ТН ВЭД ЕАЭС", value: "0401201100" },
          { id: 23557, name: "Декларация о соответствии", value: "D-17:::2024-02-29" },
          { id: 23561, name: "Сертификат соответствия", value: "C-10:::2024-02-29" },
        ],
      },
    },
    [{ code: 8, name: "Молоко", alias: "milk" }],
    [],
  );
  expect(mixed.create).not.toHaveProperty("chzCertificate");
  expect(mixed.create).not.toHaveProperty("chzProduction");
});

it("offers the permit type on update and only applies selected catalog details", async () => {
  const existing = {
    ...milk,
    chzProduction: { tnved: "0401201100" },
    chzCertificate: { kind: "CONFORMITY_DECLARATION" as const, number: "D-17", date: "2024-02-29" },
  };
  const api = await open([existing]);
  api.updateProduct.mockResolvedValue(existing);
  invoke.mockResolvedValue([
    {
      gtin: milk.gtin14,
      card: {
        ...card,
        attributes: [
          { id: 23561, name: "Сертификат соответствия", value: "D-17:::2024-02-29" },
          { name: "Код ТНВЭД ЕАЭС", value: "0401209900" },
          { name: "Срок годности", value: "17 дней" },
        ],
      },
    },
  ]);
  fireEvent.click(
    await screen.findByRole("button", { name: "Изменить товар «" + milk.name + "»" }),
  );
  click("Обновить из ЧЗ");
  await screen.findByText("Луг");
  const choice = screen.getByRole("checkbox", { name: /Разрешительный документ/ });
  expect(choice.getAttribute("aria-checked") === "true").toBe(false);
  expect(screen.getByText(/Декларация о соответствии.*→.*Сертификат соответствия/u)).toBeTruthy();
  fireEvent.click(choice);
  fireEvent.click(screen.getByRole("checkbox", { name: /Код ТН ВЭД ЕАЭС/ }));
  click("Применить выбранное");
  click("Сохранить");
  await waitFor(() =>
    expect(api.updateProduct.mock.calls[0]?.[2]).toMatchObject({
      chzProduction: { tnved: "0401209900" },
      shelfLifeDays: 10,
      chzCertificate: { kind: "CONFORMITY_CERTIFICATE", number: "D-17", date: "2024-02-29" },
    }),
  );
});

it("uses structured GTIN details and never resurrects an expired, inactive or ambiguous permit from attributes", () => {
  const permit = {
    kind: "CONFORMITY_DECLARATION",
    number: "D-17",
    date: "2024-02-29",
    dateTo: "2099-12-31",
  };
  const suggested = (permits: (typeof permit)[]) =>
    proposal(
      {
        gtin,
        card: {
          ...card,
          isSet: false,
          isKit: false,
          composition: [],
          categories: [],
          detailedStatuses: [],
          tnved: "0401201100",
          permits,
          attributes: [
            { id: 23557, name: "Декларация о соответствии", value: "D-17:::2024-02-29" },
          ],
        },
      },
      [{ code: 8, name: "Молоко", alias: "milk" }],
      [],
    ).create;
  expect(suggested([permit])).toMatchObject({
    chzProduction: { tnved: "0401201100" },
    chzCertificate: { kind: permit.kind, number: permit.number, date: permit.date },
  });
  expect(suggested([permit])?.chzCertificate).not.toHaveProperty("dateTo");
  expect(suggested([])).not.toHaveProperty("chzCertificate");
  expect(suggested([{ ...permit, dateTo: "2024-12-31" }])).not.toHaveProperty("chzCertificate");
  expect(suggested([{ ...permit, dateTo: "wrong" }])).not.toHaveProperty("chzCertificate");
  expect(suggested([permit, { ...permit, number: "D-18" }])).not.toHaveProperty("chzCertificate");
});
