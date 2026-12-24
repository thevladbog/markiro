import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

import productFixture from "../proto/fixtures/office-product.json";
import { HostError } from "../src/host/client.js";
import { ChzError } from "../src/host/chz-aggregation.js";
import { officeProductSchema } from "../src/host/protocol.js";
import { chzOrders, type ChzDocumentRow, type ChzOrder } from "../src/host/chz-documents.js";
import { ChzDocumentsPage } from "../src/office/chz/documents/ChzDocumentsPage.js";
import { ChzOrderPage } from "../src/office/chz/documents/ChzOrderPage.js";
import { ChzOrderPrintForm } from "../src/office/chz/documents/ChzOrderPrintForm.js";
import { NewChzOrderPage } from "../src/office/chz/documents/NewChzOrderPage.js";
import { saveChzConnection } from "../src/office/chz/connection.js";
import { createOfficeQueryClient, officeKeys } from "../src/office/office-query.js";
import { OfficeSessionProvider } from "../src/office/office-session.js";
import { fakeHostApi, fakeOfficeSession } from "./support/office.js";
import { WITHOUT_CHZ } from "./support/license.js";
import { chooseText } from "./support/select.js";

const id = "77777777-7777-4777-8777-777777777777";
const productId = "22222222-2222-4222-8222-222222222222";
const createdAt = "2026-12-01T10:00:00Z";
const row: ChzDocumentRow = {
  id,
  type: "order",
  environment: "sandbox",
  state: "registered",
  createdAt,
  updatedAt: createdAt,
  externalId: null,
  productName: "Молоко 3,2%",
  gtin: "04600682000013",
  shiftId: null,
  shiftNumber: null,
  level: null,
  expiresAt: null,
  expiryKind: "none",
  bufferStatus: null,
};

const receivedOrderId = "88888888-8888-4888-8888-888888888888";
const receivedOrder: ChzOrder = {
  id,
  productId,
  gtin: "04600682000013",
  productName: "Молоко 3,2%",
  productGroup: "milk",
  participantInn: "7707083893",
  environment: "sandbox",
  omsId: "99999999-9999-4999-8999-999999999999",
  quantity: 18,
  templateId: 20,
  releaseMethod: "PRODUCTION",
  paymentType: 1,
  serialNumbers: [],
  status: "complete",
  orderId: receivedOrderId,
  receivedCount: 18,
  bufferStatus: "EXHAUSTED",
  availableCount: 0,
  receiveNeedsReconciliation: false,
  receiveAttemptId: null,
  attemptId: "99998888-8888-4888-8888-888888888888",
  receiveQuantity: null,
  blockIds: [],
  receiptDeadlines: [],
  expiresAt: null,
  reportDueAt: null,
  rejectionReason: null,
  epoch: "77887788-7788-4788-8788-778877887788",
  createdAt,
  updatedAt: createdAt,
};

function mount(
  api: ReturnType<typeof fakeHostApi>,
  url: string,
  client = createOfficeQueryClient(),
) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider client={client}>
        <OfficeSessionProvider value={fakeOfficeSession({ api })}>
          <Routes>
            <Route path="/chz-documents" element={<ChzDocumentsPage />} />
            <Route path="/chz-documents/new" element={<NewChzOrderPage />} />
            <Route path="/chz-documents/orders/:id" element={<ChzOrderPage />} />
          </Routes>
        </OfficeSessionProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("keeps the document registry readable without offering sync or a new order when unlicensed", async () => {
  const api = fakeHostApi({
    getLicense: vi.fn(async () => WITHOUT_CHZ),
    listChzDocuments: vi.fn(async () => ({ rows: [row], total: 1, page: 1, pageCount: 1 })),
  });
  mount(api, "/chz-documents");
  expect(await screen.findByRole("link", { name: /Заказ кодов ЗК-77777777/u })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Загрузить из ЧЗ" })).toBeNull();
  expect(screen.queryByText("Заказать коды")).toBeNull();
  expect(await screen.findByText(/Обмен с Честным знаком не входит в лицензию/u)).toBeTruthy();
});

it("blocks a direct link to new orders until a CHZ license is available", async () => {
  saveTestConnection();
  const api = fakeHostApi({
    getLicense: vi.fn(async () => WITHOUT_CHZ),
  });
  mount(api, "/chz-documents/new");
  expect(await screen.findByText(/Обмен с Честным знаком не входит в лицензию/u)).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Товар из каталога" })).toBeNull();
  expect(api.listProducts).not.toHaveBeenCalled();
});

it("tags both environments in the document registry", async () => {
  const api = fakeHostApi({
    listChzDocuments: vi.fn(async () => ({
      rows: [row, { ...row, id: receivedOrderId, environment: "production" as const }],
      total: 2,
      page: 1,
      pageCount: 1,
    })),
  });
  mount(api, "/chz-documents");
  const table = within(await screen.findByRole("table"));
  expect((await table.findByText("Рабочий")).classList).toContain("mk-badge--steel");
  expect(table.getByText("Тестовый").classList).toContain("mk-badge--warn");
});

it("restores server registry filters and table position when returning from an order", async () => {
  const api = fakeHostApi({
    listChzDocuments: vi.fn(async () => ({ rows: [row], total: 70, page: 2, pageCount: 4 })),
    getChzOrder: vi.fn(async (): Promise<ChzOrder> => ({ ...receivedOrder })),
    getChzOrderHistory: vi.fn(async () => []),
  });
  const url =
    "/chz-documents?tab=order&state=registered&environment=sandbox&q=04600682000013&page=2";
  mount(api, url);
  const link = await screen.findByRole("link", { name: /Заказ кодов ЗК-77777777/u });
  fireEvent.click(link);
  await screen.findByRole("heading", { name: "Заказ кодов ЗК-77777777" });
  fireEvent.click(screen.getByRole("link", { name: "К документам ЧЗ" }));
  const restored = await screen.findByRole("link", { name: /Заказ кодов ЗК-77777777/u });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(screen.getByRole("tab", { name: "Заказы кодов" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  expect(api.listChzDocuments).toHaveBeenLastCalledWith(expect.any(String), {
    type: "order",
    state: "registered",
    environment: "sandbox",
    query: "04600682000013",
    page: 2,
  });
});

it("keeps local exports but blocks a new code request when CHZ is withdrawn", async () => {
  saveTestConnection();
  const api = fakeHostApi({
    getLicense: vi.fn(async () => WITHOUT_CHZ),
    getChzOrder: vi.fn(async (): Promise<ChzOrder> => ({
      ...receivedOrder,
      status: "submitted",
      receivedCount: 3,
      bufferStatus: "ACTIVE",
      availableCount: 15,
    })),
    getChzOrderHistory: vi.fn(async () => []),
  });
  mount(api, `/chz-documents/orders/${id}`);
  expect(await screen.findByText(/Обмен с Честным знаком не входит в лицензию/u)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Получить коды" })).toBeNull();
  expect(screen.getByRole("button", { name: "Выгрузить коды" })).toHaveProperty("disabled", false);
  expect(api.receiveChzOrder).not.toHaveBeenCalled();
});

it("lets operators choose a file format and saves stored codes without consulting СУЗ", async () => {
  const api = fakeHostApi({
    getChzOrder: vi.fn(async (): Promise<ChzOrder> => ({ ...receivedOrder })),
    getChzOrderHistory: vi.fn(async () => []),
    exportChzOrder: vi.fn(async () => ({
      segments: ["Выгрузки", "Заказы кодов", id],
      path: "Выгрузки/Заказы кодов/Заказ",
      files: ["Коды маркировки.csv"],
    })),
  });
  mount(api, `/chz-documents/orders/${id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Выгрузить коды" }));
  fireEvent.click(screen.getByRole("radio", { name: "CSV" }));
  fireEvent.click(screen.getByRole("radio", { name: "Без криптохвоста" }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить файл" }));
  await screen.findByText("Файл с кодами сохранён.");
  expect(screen.getByText("Выгрузки/Заказы кодов/Заказ")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Открыть папку" })).toBeTruthy();
  expect(api.exportChzOrder).toHaveBeenCalledWith(expect.any(String), id, "csv", false);
  expect(api.receiveChzOrder).not.toHaveBeenCalled();
});

const connection = {
  environment: "sandbox",
  thumbprint: "CB017E101EDCBA9876543210EFABCD123456ABCD",
  usePowerOfAttorney: false,
} as const;
const oms = {
  omsId: receivedOrder.omsId,
  omsConnection: "99339933-9933-4933-8933-993399339933",
};
function saveTestConnection() {
  const { user } = fakeOfficeSession();
  saveChzConnection("markiro.standalone.chz.local." + user.id, connection, { sandbox: oms });
}

it("keeps the previous sync cursor and its acknowledged changes when a later batch fails", async () => {
  saveTestConnection();
  const cursor = { id: "document-cursor", date: createdAt };
  const invoke = vi
    .fn<(command: string, args?: unknown) => Promise<unknown>>()
    .mockResolvedValueOnce({ changed: 1, next: cursor })
    .mockResolvedValueOnce({ changed: 2, next: null, failure: { code: "chz_unreachable" } })
    .mockResolvedValueOnce({ changed: 3, next: null });
  const api = fakeHostApi({
    listProductGroups: vi.fn(async () => [{ code: 8, alias: "milk", name: "Молочная продукция" }]),
    listChzDocuments: vi.fn(async () => ({ rows: [], total: 0, page: 1, pageCount: 1 })),
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  try {
    mount(api, "/chz-documents");
    fireEvent.click(await screen.findByRole("button", { name: "Загрузить из ЧЗ" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Товарная группа" }));
    fireEvent.click(await screen.findByRole("option", { name: "Молочная продукция" }));
    fireEvent.click(screen.getByRole("button", { name: "Загрузить документы" }));
    await screen.findByText("Добавлено или обновлено документов: 1");
    const more = screen.getByRole("button", { name: "Загрузить ещё" });
    fireEvent.click(more);
    await screen.findByText("Добавлено или обновлено документов: 3");
    await waitFor(() => expect(more).toHaveProperty("disabled", false));
    fireEvent.click(more);
    await screen.findByText("Добавлено или обновлено документов: 6");
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      "chz_sync_documents",
      expect.objectContaining({ cursor }),
      undefined,
    );
    expect(invoke).toHaveBeenNthCalledWith(
      3,
      "chz_sync_documents",
      expect.objectContaining({ cursor }),
      undefined,
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it("restores a pending receipt through the saved order without requesting a new block", async () => {
  saveTestConnection();
  const api = fakeHostApi({
    getChzOrder: vi.fn(async (): Promise<ChzOrder> => ({
      ...receivedOrder,
      status: "submitted",
      receivedCount: 3,
      bufferStatus: "CLOSED",
      receiveNeedsReconciliation: true,
    })),
    receiveChzOrder: vi.fn(async (): Promise<ChzOrder> => ({ ...receivedOrder })),
    getChzOrderHistory: vi.fn(async () => []),
  });
  mount(api, `/chz-documents/orders/${id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Сверить получение" }));
  await screen.findByText("Сохранено кодов: 15.");
  expect(api.receiveChzOrder).toHaveBeenCalledWith(
    expect.any(String),
    id,
    { ...connection, ...oms },
    true,
  );
});

it("replays an accepted order from this PC without a license, settings or a new SUZ request", async () => {
  const invoke = vi.fn(async () => ({ ...receivedOrder, status: "submitted", receivedCount: 0 }));
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const api = fakeHostApi({
    getLicense: vi.fn(async () => WITHOUT_CHZ),
    getChzOrder: vi.fn(async (): Promise<ChzOrder> => ({
      ...receivedOrder,
      status: "sending",
      orderId: null,
      receivedCount: 0,
      bufferStatus: null,
    })),
    replayChzOrder: vi.fn(chzOrders.replay),
  });
  mount(api, `/chz-documents/orders/${id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Записать сохранённый ответ" }));
  await screen.findByText("Ответ с этого компьютера записан на хосте.");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith(
    "chz_order_replay",
    { officeToken: expect.any(String), orderId: id },
    undefined,
  );
  expect(api.refreshChzOrder).not.toHaveBeenCalled();
  expect(api.submitChzOrder).not.toHaveBeenCalled();
  expect(api.receiveChzOrder).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Записать сохранённый ответ" })).toBeNull();
});

it("keeps the accepted SUZ order ID when a background refresh loses the host", async () => {
  saveTestConnection();
  const reserved: ChzOrder = {
    ...receivedOrder,
    status: "reserved",
    orderId: null,
    receivedCount: 0,
    bufferStatus: null,
  };
  const getChzOrder = vi
    .fn(async (): Promise<ChzOrder> => ({ ...reserved, status: "sending" }))
    .mockResolvedValueOnce(reserved)
    .mockRejectedValueOnce(new ChzError("chz_unreachable"));
  const api = fakeHostApi({
    getChzOrder,
    submitChzOrder: vi.fn(async () => {
      throw new ChzError("chz_order_unrecorded", receivedOrderId);
    }),
    getChzOrderHistory: vi.fn(async () => []),
  });
  mount(api, `/chz-documents/orders/${id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Подписать и отправить" }));
  const retry = await screen.findByRole("button", { name: "Повторить" });
  expect(screen.getByRole("heading", { name: "Заказ кодов ЗК-77777777" })).toBeTruthy();
  fireEvent.click(retry);
  const remoteField = await screen.findByRole("textbox", { name: "ID заказа в СУЗ" });
  expect(remoteField).toHaveProperty("value", receivedOrderId);
});

it("removes receipt eligibility when the order reaches its expiry while open", async () => {
  saveTestConnection();
  const start = new Date("2026-12-01T10:00:00Z");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(start);
  try {
    const api = fakeHostApi({
      getChzOrder: vi.fn(async (): Promise<ChzOrder> => ({
        ...receivedOrder,
        status: "submitted",
        receivedCount: 0,
        bufferStatus: "ACTIVE",
        availableCount: 9,
        expiresAt: "2026-12-01T10:00:01Z",
      })),
      getChzOrderHistory: vi.fn(async () => []),
    });
    mount(api, `/chz-documents/orders/${id}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByRole("button", { name: "Получить коды" })).toHaveProperty("disabled", false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(950);
    });
    expect(screen.queryByRole("button", { name: "Получить коды" })).toBeNull();
    expect(screen.getByText("Срок истёк", { selector: ".mk-alert__title" })).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [11, "шаблон"],
  [3, "сведения о производстве"],
  [7, "отдельное подключение"],
  [15, "версию хоста"],
] as const)(
  "explains the unsupported group %i without suggesting a duplicate or retrying",
  async (code, reason) => {
    saveTestConnection();
    const product = officeProductSchema.parse({
      ...productFixture,
      id: productId,
      name: "Товар для проверки",
      chzProductGroupCode: code,
    });
    const api = fakeHostApi({
      listProducts: vi.fn(async () => [product]),
      listProductGroups: vi.fn(async () => []),
      getChzOrderOptions: vi.fn(async () => {
        throw new HostError({
          kind: "api",
          status: 409,
          code: "conflict",
          message: "unsupported",
          details: { constraint: "unsupported_chz_group" },
        });
      }),
    });
    mount(api, "/chz-documents/new");
    fireEvent.click(await screen.findByRole("combobox", { name: "Товар из каталога" }));
    fireEvent.click(await screen.findByRole("option", { name: /Товар для проверки/u }));
    fireEvent.change(screen.getByRole("textbox", { name: "Количество кодов" }), {
      target: { value: "10" },
    });
    const message = await screen.findByText(
      /Автоном пока не поддерживает заказ кодов для этой товарной группы/u,
    );
    expect(message.parentElement?.textContent).toContain(reason);
    expect(screen.queryByRole("combobox", { name: "Оплата" })).toBeNull();
    expect(screen.queryByText("Такая запись уже есть.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
    expect(screen.getByRole("button", { name: "Проверить заказ" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(api.createChzOrder).not.toHaveBeenCalled();
  },
);

it.each([
  { payment: 2, reservedPayment: 2, label: "При нанесении" },
  { payment: 1, reservedPayment: 1, label: "При эмиссии" },
  { payment: 2, reservedPayment: 1, label: "При нанесении" },
] as const)(
  "sends only when the reviewed payment ($label) matches reservation $reservedPayment",
  async ({ payment, reservedPayment, label }) => {
    saveTestConnection();
    const product = officeProductSchema.parse({
      ...productFixture,
      id: productId,
      name: receivedOrder.productName,
      gtin14: receivedOrder.gtin,
      chzProductGroupCode: 8,
    });
    const api = fakeHostApi({
      listProducts: vi.fn(async () => [product]),
      listProductGroups: vi.fn(async () => []),
      getChzOrderOptions: vi.fn(async () => ({
        productId,
        gtin: product.gtin14,
        productGroup: "milk",
        participantInn: receivedOrder.participantInn,
        formats: [{ templateId: 20, name: "Молочная продукция" }],
        serialLength: 5,
      })),
      createChzOrder: vi.fn(async (): Promise<ChzOrder> => ({
        ...receivedOrder,
        paymentType: reservedPayment,
        status: "reserved",
      })),
      submitChzOrder: vi.fn(async (): Promise<ChzOrder> => ({ ...receivedOrder })),
      getChzOrder: vi.fn(async (): Promise<ChzOrder> => ({ ...receivedOrder })),
      getChzOrderHistory: vi.fn(async () => []),
    });
    mount(api, "/chz-documents/new");
    fireEvent.click(await screen.findByRole("combobox", { name: "Товар из каталога" }));
    await screen.findByRole("option", { name: /Молоко 3,2%/u });
    fireEvent.change(screen.getByRole("searchbox", { name: "Название или GTIN" }), {
      target: { value: product.gtin14 },
    });
    fireEvent.click(screen.getByRole("option", { name: /Молоко 3,2%/u }));
    fireEvent.change(screen.getByRole("textbox", { name: "Количество кодов" }), {
      target: { value: "18" },
    });
    const paymentSelect = screen.getByRole("combobox", { name: "Оплата" });
    expect(paymentSelect.textContent).toContain("При нанесении");
    if (payment === 1) {
      fireEvent.click(paymentSelect);
      fireEvent.click(await screen.findByRole("option", { name: "При эмиссии" }));
    }
    const review = screen.getByRole("button", { name: "Проверить заказ" });
    await waitFor(() => expect(review).toHaveProperty("disabled", false));
    expect(screen.queryByRole("combobox", { name: "Формат кода" })).toBeNull();
    fireEvent.click(review);
    expect(api.createChzOrder).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "Подтвердите параметры заказа" });
    expect(within(dialog).getByText(label)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Подписать и отправить" }));
    await screen.findByRole("heading", { name: "Заказ кодов ЗК-77777777" });
    expect(api.createChzOrder).toHaveBeenCalledWith(expect.any(String), {
      id: expect.any(String),
      productId,
      environment: "sandbox",
      omsId: oms.omsId,
      quantity: 18,
      templateId: 20,
      releaseMethod: "PRODUCTION",
      paymentType: payment,
      serialNumbers: [],
    });
    if (payment !== reservedPayment) {
      expect(api.submitChzOrder).not.toHaveBeenCalled();
      expect(screen.getByText(/Параметры заказа изменились/u)).toBeTruthy();
      return;
    }
    expect(api.submitChzOrder).toHaveBeenCalledWith(expect.any(String), id, {
      ...connection,
      ...oms,
    });
  },
);

it("preserves the reviewed draft but blocks submission during a license read failure", async () => {
  saveTestConnection();
  const product = officeProductSchema.parse({
    ...productFixture,
    id: productId,
    name: "Кефир",
    chzProductGroupCode: 8,
  });
  const api = fakeHostApi({
    listProducts: vi.fn(async () => [product]),
    listProductGroups: vi.fn(async () => []),
    getChzOrderOptions: vi.fn(async () => ({
      productId,
      gtin: product.gtin14,
      productGroup: "milk",
      participantInn: receivedOrder.participantInn,
      formats: [{ templateId: 20, name: "Молочная продукция" }],
      serialLength: 5,
    })),
  });
  const client = createOfficeQueryClient();
  mount(api, "/chz-documents/new", client);
  fireEvent.click(await screen.findByRole("combobox", { name: "Товар из каталога" }));
  fireEvent.click(await screen.findByRole("option", { name: /Кефир/u }));
  fireEvent.change(screen.getByRole("textbox", { name: "Количество кодов" }), {
    target: { value: "1" },
  });
  fireEvent.click(screen.getByRole("combobox", { name: "Серийные номера" }));
  fireEvent.click(await screen.findByRole("option", { name: /Собственные/u }));
  const serials = screen.getByRole("textbox", { name: "Собственные серийные номера" });
  fireEvent.change(serials, { target: { value: "ABC12" } });
  const review = screen.getByRole("button", { name: "Проверить заказ" });
  await waitFor(() => expect(review).toHaveProperty("disabled", false));
  fireEvent.click(review);
  const dialog = await screen.findByRole("dialog", { name: "Подтвердите параметры заказа" });
  api.getLicense.mockRejectedValueOnce(new Error("offline"));
  await act(() => client.invalidateQueries({ queryKey: officeKeys.license }));
  const retry = await within(dialog).findByRole("button", { name: "Повторить" });
  const send = within(dialog).getByRole("button", { name: "Подписать и отправить" });
  expect(send).toHaveProperty("disabled", true);
  fireEvent.click(send);
  expect(api.createChzOrder).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(send).toHaveProperty("disabled", false));
  expect(screen.getByRole("dialog")).toBe(dialog);
  fireEvent.click(within(dialog).getByRole("button", { name: "Отмена" }));
  expect(screen.getByRole("textbox", { name: "Собственные серийные номера" })).toHaveProperty(
    "value",
    "ABC12",
  );
  expect(screen.getByRole("textbox", { name: "Количество кодов" })).toHaveProperty("value", "1");
});

it("uses the chosen format's serial length and omits the payment choice for a fixed group", async () => {
  saveTestConnection();
  const product = officeProductSchema.parse({
    ...productFixture,
    id: productId,
    name: "Полуфабрикат",
    chzProductGroupCode: 52,
  });
  const api = fakeHostApi({
    listProducts: vi.fn(async () => [product]),
    listProductGroups: vi.fn(async () => []),
    getChzOrderOptions: vi.fn(async () => ({
      productId,
      gtin: product.gtin14,
      productGroup: "frozen",
      participantInn: receivedOrder.participantInn,
      paymentSelectable: false,
      serialLength: 5,
      formats: [
        { templateId: 83, name: "Короткий код", serialLength: 5 },
        { templateId: 84, name: "Полный код", serialLength: 12 },
      ],
    })),
    createChzOrder: vi.fn(async () => {
      throw new HostError({
        kind: "api",
        status: 409,
        code: "conflict",
        message: "conflict",
        details: { constraint: "chz_order_pending" },
      });
    }),
  });
  mount(api, "/chz-documents/new");
  fireEvent.click(await screen.findByRole("combobox", { name: "Товар из каталога" }));
  fireEvent.click(await screen.findByRole("option", { name: /Полуфабрикат/u }));
  const format = await screen.findByRole("combobox", { name: "Формат кода" });
  expect(screen.queryByRole("combobox", { name: "Оплата" })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Количество кодов" }), {
    target: { value: "1" },
  });
  const serialMode = screen.getByRole("combobox", { name: "Серийные номера" });
  fireEvent.click(serialMode);
  fireEvent.click(await screen.findByRole("option", { name: /Собственные/u }));
  await waitFor(() => expect(document.activeElement).toBe(serialMode));
  const review = screen.getByRole("button", { name: "Проверить заказ" });
  expect(screen.getByText(/Выберите формат кода, чтобы узнать длину номера/u)).toBeTruthy();
  fireEvent.click(format);
  fireEvent.click(await screen.findByRole("option", { name: /Короткий код/u }));
  const input = screen.getByRole("textbox", { name: "Собственные серийные номера" });
  fireEvent.change(input, { target: { value: "ABC12" } });
  expect(format.textContent).toContain("Короткий код");
  expect(review).toHaveProperty("disabled", false);
  fireEvent.click(format);
  fireEvent.click(await screen.findByRole("option", { name: /Полный код/u }));
  expect(review).toHaveProperty("disabled", true);
  fireEvent.change(input, { target: { value: "ABC123456789" } });
  fireEvent.click(review);
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).not.toContain("При нанесении");
  fireEvent.click(within(dialog).getByRole("button", { name: "Подписать и отправить" }));
  await screen.findByText(/По этому GTIN уже есть заказ/u);
  expect(api.createChzOrder).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      templateId: 84,
      paymentType: null,
      serialNumbers: ["ABC123456789"],
    }),
  );
  expect(api.submitChzOrder).not.toHaveBeenCalled();
});

it("cancels a prepared order after confirmation without a SUZ connection", async () => {
  const reserved: ChzOrder = {
    ...receivedOrder,
    status: "reserved",
    orderId: null,
    receivedCount: 0,
    availableCount: null,
    bufferStatus: null,
  };
  const api = fakeHostApi({
    getChzOrder: vi.fn(async () => reserved),
    getChzOrderHistory: vi.fn(async () => []),
    cancelChzOrder: vi.fn(async (): Promise<ChzOrder> => ({ ...reserved, status: "cancelled" })),
  });
  mount(api, `/chz-documents/orders/${id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Отменить подготовленный заказ" }));
  expect(api.cancelChzOrder).not.toHaveBeenCalled();
  await screen.findByRole("dialog", { name: "Отменить подготовленный заказ?" });
  fireEvent.click(screen.getByRole("button", { name: "Отменить заказ" }));
  await screen.findByText("Отменён");
  expect(api.cancelChzOrder).toHaveBeenCalledWith(expect.any(String), id);
  expect(api.submitChzOrder).not.toHaveBeenCalled();
});

it("shows both dates when a partially received order has an earlier application deadline", async () => {
  const partial: ChzOrder = {
    ...receivedOrder,
    status: "submitted",
    receivedCount: 6,
    availableCount: 12,
    bufferStatus: "ACTIVE",
    expiresAt: "2099-12-25T10:00:00Z",
    reportDueAt: "2099-12-18T10:00:00Z",
    paymentType: 2,
  };
  const api = fakeHostApi({
    getChzOrder: vi.fn(async () => partial),
    getChzOrderHistory: vi.fn(async () => []),
  });
  mount(api, `/chz-documents/orders/${id}`);
  await screen.findByText("Отчёт о нанесении до 18.12.2099");
  expect(screen.getByText("Получить до 25.12.2099")).toBeTruthy();
});

it("shows per-block deadlines only when saved blocks have distinct application dates", async () => {
  const blockA = "99998888-8888-4888-8888-888888888888";
  const blockB = "88887777-7777-4777-8777-777777777777";
  const api = fakeHostApi({
    getChzOrder: vi.fn(async (): Promise<ChzOrder> => ({
      ...receivedOrder,
      paymentType: 2,
      reportDueAt: "2099-12-18T21:00:00Z",
      blockIds: [blockA, blockB],
      receiptDeadlines: [
        { blockId: blockA, count: 6, reportDueAt: "2099-12-18T21:00:00Z" },
        { blockId: blockB, count: 12, reportDueAt: null },
      ],
    })),
    getChzOrderHistory: vi.fn(async () => []),
  });
  mount(api, `/chz-documents/orders/${id}`);
  const summary = await screen.findByText("Сроки по полученным блокам");
  const disclosure = summary.closest("details");
  expect(disclosure?.open).toBe(false);
  if (disclosure !== null) disclosure.open = true;
  const table = screen.getByRole("table", { name: "Сроки по полученным блокам" });
  expect(table.textContent).toContain("18.12.2099");
  expect(table.textContent).toContain("Срок неизвестен");
});

it("shows the first confirmed print for each code and keeps PDF separate", async () => {
  const codeId = "0104600682000013215ABC12";
  const api = fakeHostApi({
    getChzOrder: vi.fn(async () => receivedOrder),
    getChzOrderPrintHistory: vi.fn(async () => ({
      codes: [
        {
          n: 1,
          cis: codeId,
          firstPrintedAt: "2026-12-01T10:01:00Z",
          firstJobId: id,
          actor: "Ирина Смирнова",
        },
      ],
      jobs: [
        {
          id,
          first: 1,
          quantity: 18,
          template: "product_v1" as const,
          queue: null,
          state: "saved" as const,
          spoolerId: null,
          createdAt,
          updatedAt: createdAt,
          actor: "Ирина Смирнова",
          confirmedCount: 0,
          nextFirst: 1,
          nextQuantity: 18,
        },
      ],
      confirmedCount: 1,
      rangeConfirmedCount: 0,
      firstPrintedAt: "2026-12-01T10:01:00Z",
      moreCodes: false,
      moreJobs: false,
    })),
  });
  mount(api, `/chz-documents/orders/${id}`);
  fireEvent.click(await screen.findByRole("tab", { name: "Печать" }));
  const matchingCode = await screen.findByText(codeId);
  expect(matchingCode.closest("tr")?.textContent).toContain("Ирина Смирнова");
  expect(screen.getByText("1 из 18")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Задания" }));
  expect(screen.getByText("PDF сохранён")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Подтвердить печать" })).toBeNull();
});

it("checks range bounds before offering to save labels and only fetches the chosen preview", async () => {
  const api = fakeHostApi({
    getChzOrder: vi.fn(async () => receivedOrder),
    getChzOrderPrintCodes: vi.fn(async () => []),
  });
  mount(api, `/chz-documents/orders/${id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Печать этикеток" }));
  fireEvent.click(screen.getByRole("tab", { name: "В PDF" }));
  const first = screen.getByRole("textbox", { name: "С какого кода" });
  const quantity = screen.getByRole("textbox", { name: "Количество этикеток" });
  fireEvent.change(first, { target: { value: "16" } });
  expect(screen.getByRole("button", { name: "Сохранить PDF" })).toHaveProperty("disabled", true);
  fireEvent.change(quantity, { target: { value: "3" } });
  expect(screen.getByText("Коды № 16–18 из 18 полученных")).toBeTruthy();
  await waitFor(() =>
    expect(api.getChzOrderPrintCodes).toHaveBeenCalledWith(expect.any(String), id, {
      first: 16,
      quantity: 1,
    }),
  );
  expect(screen.getByRole("button", { name: "Сохранить PDF" })).toHaveProperty("disabled", false);
});

it("records the physical subrange selected by the operator", async () => {
  const job = {
    id,
    first: 1,
    quantity: 18,
    template: "product_v1" as const,
    queue: "Office queue",
    state: "queued" as const,
    spoolerId: 5,
    createdAt,
    updatedAt: createdAt,
    actor: "Ирина Смирнова",
    confirmedCount: 0,
    nextFirst: 1,
    nextQuantity: 18,
  };
  const api = fakeHostApi({
    getChzOrder: vi.fn(async () => receivedOrder),
    getChzOrderPrintHistory: vi.fn(async () => ({
      codes: [],
      jobs: [job],
      confirmedCount: 0,
      rangeConfirmedCount: 0,
      firstPrintedAt: null,
      moreCodes: false,
      moreJobs: false,
    })),
    confirmChzOrderPrint: vi.fn(async () => job),
  });
  mount(api, `/chz-documents/orders/${id}`);
  fireEvent.click(await screen.findByRole("tab", { name: "Печать" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Задания" }));
  fireEvent.click(screen.getByRole("button", { name: "Подтвердить печать" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Сколько напечатано" }), {
    target: { value: "14" },
  });
  const submit = screen.getByRole("button", { name: "Подтвердить 14" });
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Задание завершено или остановлено в Windows." }),
  );
  fireEvent.click(submit);
  await waitFor(() =>
    expect(api.confirmChzOrderPrint).toHaveBeenCalledWith(expect.any(String), id, {
      id,
      epoch: receivedOrder.epoch,
      first: 1,
      quantity: 14,
    }),
  );
});

it("requires verified print history and refreshes the warning if another office printed", async () => {
  const invoke = vi.fn(async (command: string) => {
    if (command === "supports_windows_printing") return true;
    if (command === "list_usb_printers") return [{ name: "Office queue", port: "USB002" }];
    if (command === "chz_order_printer_dpi") return 203;
    return null;
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  try {
    let count = 0;
    const history = vi.fn(async () => ({
      codes: [],
      jobs: [],
      confirmedCount: count,
      rangeConfirmedCount: count,
      firstPrintedAt: null,
      moreCodes: false,
      moreJobs: false,
    }));
    history.mockRejectedValueOnce(new Error("offline"));
    const cis = "0104600682000013215ABC12";
    const api = fakeHostApi({
      getChzOrderPrintCodes: vi.fn(async () => [{ cis, raw: cis + "\u001d93VXQI" }]),
      getChzOrderPrintHistory: history,
      outputChzOrderPrint: vi.fn(async () => {
        count = 1;
        return { state: "failed" as const, error: "chz_print_history_changed", savedFolder: null };
      }),
    });
    render(
      <QueryClientProvider client={createOfficeQueryClient()}>
        <OfficeSessionProvider value={fakeOfficeSession({ api })}>
          <ChzOrderPrintForm
            order={receivedOrder}
            preset={{ first: 1, quantity: 1, template: "square20_v1", queue: "Office queue" }}
            onClose={vi.fn()}
            onResult={vi.fn()}
          />
        </OfficeSessionProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(invoke.mock.calls.some(([cmd]) => cmd === "chz_order_check_print_label")).toBe(true),
    );
    const send = screen.getByRole("button", { name: "Отправить на печать" });
    expect(send).toHaveProperty("disabled", true);
    fireEvent.click(await screen.findByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(send).toHaveProperty("disabled", false));
    chooseText("Выдача этикетки", "С отрезчиком");
    expect(send).toHaveProperty("disabled", true);
    chooseText("Язык принтера", "TSPL");
    expect(send).toHaveProperty("disabled", false);
    fireEvent.click(send);
    await screen.findByText(/Кодов с подтверждённой печатью в диапазоне: 1/u);
    expect(api.outputChzOrderPrint).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      id,
      expect.objectContaining({
        expectedConfirmedCount: 0,
        raw: { language: "tspl", outputMode: "cutter" },
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps a queue's direct label preference out of PDF exports", async () => {
  const key = "markiro.office.labelOutput.v1:Office queue";
  localStorage.setItem(key, JSON.stringify({ language: "zpl", outputMode: "peel" }));
  const invoke = vi.fn(async (command: string) => {
    if (command === "supports_windows_printing") return true;
    if (command === "list_usb_printers") return [{ name: "Office queue", port: "USB002" }];
    if (command === "chz_order_printer_dpi") return 203;
    return null;
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  try {
    const cis = "0104600682000013215ABC12";
    const api = fakeHostApi({
      getChzOrderPrintCodes: vi.fn(async () => [{ cis, raw: cis + "\u001d93VXQI" }]),
      outputChzOrderPrint: vi.fn(async () => ({
        state: "saved" as const,
        savedFolder: null,
        error: null,
      })),
    });
    render(
      <QueryClientProvider client={createOfficeQueryClient()}>
        <OfficeSessionProvider value={fakeOfficeSession({ api })}>
          <ChzOrderPrintForm
            order={receivedOrder}
            preset={{ first: 1, quantity: 1, template: "square20_v1", queue: "Office queue" }}
            onClose={vi.fn()}
            onResult={vi.fn()}
          />
        </OfficeSessionProvider>
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("combobox", { name: "Язык принтера" })).textContent).toContain(
      "ZPL",
    );
    fireEvent.click(screen.getByRole("tab", { name: "В PDF" }));
    expect(screen.queryByRole("combobox", { name: "Выдача этикетки" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить PDF" }));
    await waitFor(() => expect(api.outputChzOrderPrint).toHaveBeenCalledOnce());
    const input = vi.mocked(api.outputChzOrderPrint).mock.calls[0]?.[2];
    expect(input).toMatchObject({ queue: null, expectedConfirmedCount: null });
    expect(input).not.toHaveProperty("raw");
    expect(localStorage.getItem(key)).toBeTruthy();
  } finally {
    localStorage.removeItem(key);
    vi.unstubAllGlobals();
  }
});

it("requires an explicit replacement when the original Windows queue is missing", async () => {
  const invoke = vi.fn(async (command: string, _args?: unknown) => {
    if (command === "supports_windows_printing") return true;
    if (command === "list_usb_printers") return [{ name: "Backup queue", port: "USB002" }];
    if (command === "chz_order_printer_dpi") return 203;
    return null;
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  try {
    render(
      <QueryClientProvider client={createOfficeQueryClient()}>
        <OfficeSessionProvider value={fakeOfficeSession({ api: fakeHostApi() })}>
          <ChzOrderPrintForm
            order={receivedOrder}
            preset={{ first: 1, quantity: 1, queue: "Office queue" }}
            onClose={vi.fn()}
            onResult={vi.fn()}
          />
        </OfficeSessionProvider>
      </QueryClientProvider>,
    );
    await screen.findByText("Принтер «Office queue» недоступен. Выберите другой.");
    expect(screen.getByRole("button", { name: "Отправить на печать" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(invoke.mock.calls.some(([command]) => command === "chz_order_printer_dpi")).toBe(false);
    fireEvent.click(screen.getByRole("combobox", { name: "Принтер Windows" }));
    fireEvent.click(await screen.findByRole("option", { name: "Backup queue" }));
    await waitFor(() => {
      expect(
        invoke.mock.calls.find(([command]) => command === "chz_order_printer_dpi")?.[1],
      ).toEqual({ queue: "Backup queue" });
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
