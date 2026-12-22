import { invoiceHref } from "../content/autonom";
import { EXTRAS, SETUP, SETUP_LABELS, money, formatRoubles, type Tariff } from "../content/pricing";

// More counts all additional workplaces, including the one bundled with a new line.
// Custom configurations go into a draft: the invoice form only knows the base tariff.
export function quote(p: Tariff, add: boolean, i: number, more = 0, line = false, logo = false) {
  const once = SETUP[i];
  const lines = p.features[0];
  if (
    p.pricePerYear === null ||
    once === undefined ||
    !lines ||
    !Number.isSafeInteger(more) ||
    more < 0 ||
    (add && p.code !== "start") ||
    (more && p.code === "start")
  )
    throw new RangeError("Недопустимый расчёт");
  const quantity = p.baseSeats + more,
    seatCount = more - Number(line),
    seatCost = seatCount * EXTRAS.seat;
  if (seatCount < 0 || (logo && p.code !== "line") || (line && p.code === "start"))
    throw Error("Недопустимый состав тарифа");
  const lineCost = line ? EXTRAS.line : 0,
    logoCost = logo ? EXTRAS.logo : 0;
  const lineText = line ? (p.code === "line" ? "2 линии" : "до 4 линий") : lines.toLowerCase();
  const logoText =
    p.code === "workshop"
      ? "включён"
      : logo
        ? formatRoubles(EXTRAS.logo) + " ₽ в год"
        : p.code === "start"
          ? "не включён"
          : "не добавлен";
  const extra = add ? EXTRAS.exchange : 0,
    annual = p.pricePerYear + extra + seatCost + lineCost + logoCost,
    travel = i === 2 ? " + дорога" : "";
  if (!Number.isSafeInteger(annual + once)) throw new RangeError("Слишком много мест");
  const subject = "Счёт за «" + p.name + "»" + (add ? " с обменом с ЧЗ" : "");
  const seats = "Рабочих мест — " + quantity + " · " + lineText;
  const summary = [
    "Маркиро Автоном · «" + p.name + "» · 1 площадка",
    seats,
    "Лицензия на год — " + money(p.pricePerYear),
  ];
  if (line) summary.push("Линия с местом — " + money(EXTRAS.line) + " в год");
  if (seatCount) summary.push("Доп. места — " + seatCount + " × " + money(EXTRAS.seat) + " в год");
  summary.push("Логотип — " + logoText);
  summary.push(
    "Обмен с ЧЗ — " +
      (add ? money(extra) + " в год" : p.code === "start" ? "не подключён" : "включён"),
  );
  const sums = [
    "Первый год — " + money(annual + once) + travel,
    "Продление — " + money(annual) + " в год",
  ];
  const body = [
    ...summary,
    "Прошу выставить счёт на " + money(annual) + ".",
    once
      ? "Запуск — " +
        SETUP_LABELS[i]?.toLocaleLowerCase("ru") +
        ", " +
        money(once) +
        travel +
        ". Прошу согласовать отдельно."
      : "Самостоятельный запуск — 0 ₽.",
    ...sums,
  ].join("\n");
  const neutral = [
    ...summary,
    p.features[2],
    "Запуск разово · " + SETUP_LABELS[i] + " — " + money(once) + travel,
    ...sums,
    "Без НДС и оборудования.",
  ].join("\n");
  return {
    quantity,
    more,
    seatCount,
    seatCost,
    line,
    lineCost,
    lineText,
    logo,
    logoText,
    logoCost,
    extra,
    annual,
    once,
    first: annual + once,
    travel,
    neutral,
    subject,
    body,
    form: add || more || line || logo ? "" : invoiceHref(p.code),
  };
}
