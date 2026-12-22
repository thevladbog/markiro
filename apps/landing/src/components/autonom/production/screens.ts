import { translate } from "../../../content/home-locale";
import type { Locale } from "../../../content/pages";

export function demoContent(locale: Locale) {
  const t = translate(locale);
  const steps = [
    {
      id: "pallet-boxes",
      title: t("Собрать палету", "Build a pallet"),
      body: t(
        "Сканируйте этикетки SSCC на коробах. На экране видно, какие короба приняты, а какие ждут передачи на главный ПК.",
        "Scan the SSCC on each case. The handheld shows which cases the main PC has accepted and which are waiting to sync.",
      ),
      alt: t(
        "Палета, три короба из 84. Один принят, два в очереди.",
        "Pallet with three of 84 cases. One accepted, two queued.",
      ),
    },
    {
      id: "pallet-verdict",
      title: t("Проверить ошибку", "Check an error"),
      body: t(
        "Вместо SSCC считан код товара. Короба …78 и …61 остались на палете. Считайте этикетку короба.",
        "You scanned an item code instead of an SSCC. Cases …78 and …61 are still on the pallet. Scan the case label.",
      ),
      alt: t(
        "Терминал сообщает, что вместо кода товара нужен SSCC короба.",
        "The handheld asks for the case SSCC instead of an item code.",
      ),
    },
    {
      id: "pallet-printed",
      title: t("Напечатать этикетку", "Print a label"),
      body: t(
        "После закрытия палеты отправьте её этикетку на принтер. Терминал покажет результат печати.",
        "Close the pallet and send its label to the printer. The handheld shows the print status.",
      ),
      alt: t("Палета закрыта, этикетка напечатана.", "Pallet closed and label printed."),
    },
  ] as const;
  const tasks = [
    {
      title: t("Станция", "Station"),
      device: "monitor",
      img: "dark",
      head: t("В коробе 11 из 12", "11 of 12 bottles packed"),
      body: t(
        "Осталась одна бутылка молока. При каждом сканировании станция проверяет формат кода, товар и повторы.",
        "One bottle of milk to go. Each time you scan, the station checks the code format, verifies the product and flags duplicates.",
      ),
      detail: t(
        "«Принято» означает, что код прошёл проверку на линии. Ответ по документу смотрите в офисе.",
        "An accepted scan has passed the line checks. Look in the office for the document response.",
      ),
      alt: t(
        "Станция. В открытом коробе 11 бутылок из 12.",
        "Station with 11 of 12 bottles in the open case.",
      ),
      url: t("/rabochee-mesto-upakovki/", "/en/packing-workstation/"),
      link: t("Оборудование для линии", "Equipment for your line"),
    },
    {
      title: t("Офис", "Office"),
      device: "office-pc",
      img: "office",
      head: t("Как идёт смена", "Shift progress"),
      body: t(
        "Последнюю бутылку в коробе приняли. Теперь в офисе видно 540 из 1 200 бутылок молока. Это 45% плана.",
        "The last bottle is in the case. The office now shows 540 of 1,200 bottles of milk packed, or 45% of the target.",
      ),
      detail: t(
        "К концу смены собрали 100 коробов по 12 бутылок. Посмотрите, как ЧЗ ответил на документ об агрегации.",
        "The shift ended with 100 cases of 12 bottles each. See how Chestny ZNAK responded to the aggregation report.",
      ),
      alt: t(
        "Офис. Выпуск 540 штук из 1 200, темп 275 штук в час.",
        "Office with 540 of 1,200 bottles packed at 275 per hour.",
      ),
      url: t("/instruktsii/", "/en/instructions/"),
      link: t("Инструкции для офиса", "Office guides"),
    },
  ] as const;
  const workplaces = {
    pc: {
      title: t("Стационарная упаковка", "Packing at a fixed station"),
      body: t(
        "Подключите к компьютеру сканер и принтер. На большом экране оператор видит последний скан, заполнение короба и план смены.",
        "Connect a scanner and printer to a PC. The operator sees the last scan, the open case and the shift target on one large screen.",
      ),
      note: t(
        "Для одной станции достаточно одного рабочего места. ТСД можно подключить позже.",
        "One PC station uses one seat. You can connect a handheld later.",
      ),
      total: "728",
      unit: t("Принято на ПК", "Accepted on PC"),
      info: t("В коробе 8 из 16 бутылок", "8 of 16 bottles in the case"),
    },
    tsd: {
      title: t("Смена с терминалом в руках", "Run a shift on a handheld"),
      body: t(
        "Откройте смену на ТСД, проверяйте коды встроенным сканером, собирайте короба и печатайте этикетки. Завершите смену на терминале.",
        "Start a shift, check codes with the built-in scanner, pack cases and print labels. Close the shift on the same handheld.",
      ),
      note: t(
        "Главный ПК должен быть включён и доступен по локальной сети. Если он служит только сервером, достаточно одного рабочего места.",
        "Keep the main PC on and connected to the local network. If it only acts as a server, one seat is enough.",
      ),
      total: "699",
      unit: t("Принято на ТСД", "Accepted on handheld"),
      info: t("В коробе 11 из 16 бутылок", "11 of 16 bottles in the case"),
    },
    together: {
      title: t("Два оператора на одной линии", "Two operators on one line"),
      body: t(
        "Один оператор работает на ПК, второй — на ТСД. Каждый собирает свой короб и закрывает свою часть смены. Общий выпуск виден на обоих устройствах.",
        "One operator uses the PC and the other a handheld. Each packs a separate case and closes their part of the shift. Both see total output.",
      ),
      note: t(
        "Главный ПК связывает рабочие места по локальной сети. Упаковка работает без интернета.",
        "The main PC links workstations over the local network. Packing continues without internet.",
      ),
      total: "1 427",
      unit: t("Принято за смену", "Accepted this shift"),
      info: t("На ПК — 728, на ТСД — 699", "728 on PC and 699 on handheld"),
    },
  };
  const shift = {
    device: "tsd-long",
    img: "tsd-work-dark",
    title: t("Производственная смена на ТСД", "Production shift on a handheld"),
    alt: t(
      "В коробе 11 из 16 единиц. На этом ТСД принято 699 кодов, по смене 1 427 из 6 000.",
      "11 of 16 items in the case. This handheld has accepted 699 codes, bringing the shift total to 1,427 of 6,000.",
    ),
  };
  const exchange = [
    {
      title: t("Заказ и печать кодов", "Order and print codes"),
      short: t("Коды", "Codes"),
      result: t(
        "В окне печати видна этикетка с Data Matrix.",
        "The print preview shows a Data Matrix label.",
      ),
      body: t(
        "Закажите коды в СУЗ и выберите формат этикетки и принтер.",
        "Order codes in SUZ, then choose a label size and printer.",
      ),
      device: "labels-pc",
      img: "print-labels",
      alt: t(
        "Печать этикеток из полученного заказа. Выбраны 300 кодов и формат 58 × 40 мм.",
        "Printing 300 codes from an order on 58 × 40 mm labels.",
      ),
    },
    {
      title: t("Нанесение и ввод в оборот", "Apply codes and commission goods"),
      short: t("Ввод в оборот", "Commissioning"),
      result: t(
        "В тестовом контуре видны тип документа и число кодов.",
        "The test environment shows the document type and code count.",
      ),
      body: t(
        "По закрытой смене подготовьте отчёт о нанесении или документ о вводе в оборот.",
        "After closing a shift, prepare a code application report or a commissioning document.",
      ),
      device: "reports-pc",
      img: "production-document",
      alt: t(
        "Ввод в оборот продукции, произведённой в России. Перед отправкой документ нужно подписать.",
        "Commissioning goods made in Russia. Sign the document before sending.",
      ),
    },
    {
      title: t("Агрегация и статусы", "Aggregation and status"),
      short: t("Агрегация", "Aggregation"),
      result: t(
        "Молоко 3,2% · 100 коробов. Агрегация зарегистрирована в тестовом контуре.",
        "3.2% milk · 100 cases. Aggregation registered in the test environment.",
      ),
      body: t(
        "Передайте состав коробов, затем палет. Проверьте ответ «Честного знака».",
        "Submit case contents first, then pallet contents. Check the response from Chestny ZNAK.",
      ),
      device: "reports-pc",
      img: "chz-documents",
      alt: t(
        "Агрегация кодов в короба зарегистрирована. Видны и отклонённые документы.",
        "Case aggregation registered. Rejected documents are also visible.",
      ),
    },
  ] as const;
  const proofs = [
    {
      ...exchange[2],
      tab: t("Реестр", "Register"),
      alt: t(
        "Смена NOV01-001. Агрегация зарегистрирована в тестовом контуре.",
        "Shift NOV01-001. Aggregation registered in the test environment.",
      ),
    },
    {
      title: t("Итоги смены", "Shift totals"),
      tab: t("Итоги смены", "Shift totals"),
      img: "closed",
      device: "reports-pc",
      alt: t(
        "Смена NOV01-001 закрыта. 1 200 бутылок молока в 100 коробах по 12.",
        "Shift NOV01-001 closed. 1,200 bottles of milk in 100 cases of 12.",
      ),
    },
    {
      title: t("Документ", "Document"),
      tab: t("Документ", "Document"),
      img: "chz-receipt",
      device: "reports-pc",
      alt: t(
        "Агрегация 100 коробов. Документ отправлен в 13:27, ответ проверен в 13:28.",
        "Aggregation of 100 cases. Document sent at 13:27, response checked at 13:28.",
      ),
    },
  ] as const;
  const cider = {
    ...tasks[0],
    img: "cider",
    title: t("Смена на линии · Сидр", "Bottling line · Cider"),
    alt: t(
      "За смену принято 1 427 из 6 000 кодов. На станции — 728, на ТСД — 699. В открытом коробе на ПК 8 из 16 бутылок.",
      "1,427 of 6,000 codes accepted this shift. The PC accepted 728 and the handheld 699. The PC shows 8 of 16 bottles in the open case.",
    ),
  };

  const office = {
    ...tasks[1],
    head: t("Управляйте сменой из офиса", "Manage the shift from the office"),
    body: t(
      "Выберите товар и линию, задайте план выпуска. Во время смены следите за темпом упаковки и прогнозом завершения.",
      "Select a product and a line, then set a production target. Track packing speed and the estimated finish time throughout the shift.",
    ),
    detail: t(
      "В демосмене упаковано 540 из 1 200 бутылок молока. После закрытия смены проверьте ответ «Честного знака».",
      "In this demo, operators have packed 540 of 1,200 bottles of milk. Check the Chestny ZNAK response after closing the shift.",
    ),
  };
  return { steps, tasks, workplaces, shift, exchange, proofs, cider, office };
}

export const focus: Record<string, [number, number, number]> = {
  closed: [0.475, 0.5, 1180],
  "chz-receipt": [0.372, 0.366, 1230],
  cider: [0.39, 0.31, 1310],
  "print-labels": [0.835, 0.5, 1330],
  "production-document": [0.5, 0.5, 1190],
  "chz-documents": [0.666, 0.489, 1640],
  office: [0.71, 0.265, 1480],
  dark: [0.325, 0.55, 1150],
};
export interface DemoScreen {
  device: string;
  img: string;
  alt: string;
  title: string;
}
export const devices: Record<
  string,
  { w: number; h: number; screen: [number, number, number, number] }
> = {
  monitor: { w: 1600, h: 1150, screen: [80, 55, 1440, 820] },
  "office-pc": { w: 1700, h: 1148, screen: [130, 44, 1440, 1000] },
  "reports-pc": { w: 1700, h: 1108, screen: [130, 44, 1440, 960] },
  "labels-pc": { w: 1700, h: 1048, screen: [130, 44, 1440, 900] },
  tsd: { w: 416, h: 740, screen: [28, 50, 360, 640] },
  "tsd-long": { w: 416, h: 900, screen: [28, 50, 360, 800] },
};
const files = import.meta.glob<string>("../../../assets/production/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
export function asset(id: string) {
  const file = files["../../../assets/production/" + id + ".webp"];
  if (!file) throw new Error("Missing screenshot " + id);
  return file;
}
export function geometry(name: string) {
  const frame = devices[name];
  if (!frame) throw new Error("Missing device " + name);
  const {
    w,
    h,
    screen: [x, y, width, height],
  } = frame;
  return {
    w,
    h,
    width,
    height,
    style: `left:${(100 * x) / w}%;top:${(100 * y) / h}%;width:${(100 * width) / w}%;height:${(100 * height) / h}%`,
  };
}
