import { invoiceHref } from "../content/autonom";
import { homeLocale } from "../content/home-locale";
import type { Locale } from "../content/pages";
import { EXTRAS, SETUP, formatRoubles, type Tariff } from "../content/pricing";

// More counts all additional workplaces, including the one bundled with a new line.
// Custom configurations go into a draft: the invoice form only knows the base tariff.
export function quote(
  p: Tariff,
  add: boolean,
  i: number,
  more = 0,
  line = false,
  logo = false,
  locale: Locale = "ru",
) {
  const { t, money, setupLabels: SETUP_LABELS } = homeLocale(locale);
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
    throw new RangeError(t("Недопустимый расчёт", "Invalid estimate"));
  const quantity = p.baseSeats + more,
    seatCount = more - Number(line),
    seatCost = seatCount * EXTRAS.seat;
  if (seatCount < 0 || (logo && p.code !== "line") || (line && p.code === "start"))
    throw Error(t("Недопустимый состав тарифа", "Invalid plan configuration"));
  const lineCost = line ? EXTRAS.line : 0,
    logoCost = logo ? EXTRAS.logo : 0;
  const lineText = line
    ? p.code === "line"
      ? t("2 линии", "2 lines")
      : t("до 4 линий", "up to 4 lines")
    : lines.toLowerCase();
  const logoText =
    p.code === "workshop"
      ? t("включён", "included")
      : logo
        ? formatRoubles(EXTRAS.logo) + t(" ₽ в год", " RUB per year")
        : p.code === "start"
          ? t("не включён", "not included")
          : t("не добавлен", "not added");
  const extra = add ? EXTRAS.exchange : 0,
    annual = p.pricePerYear + extra + seatCost + lineCost + logoCost,
    travel = i === 2 ? t(" + дорога", " + travel") : "";
  if (!Number.isSafeInteger(annual + once))
    throw new RangeError(t("Слишком много мест", "Too many workstations"));
  const subject =
    t("Счёт за «", "Invoice for «") +
    p.name +
    "»" +
    (add ? t(" с обменом с ЧЗ", " with Chestny ZNAK integration") : "");
  const seats = t("Рабочих мест — ", "Workstations — ") + quantity + " · " + lineText;
  const summary = [
    t("Маркиро Автоном · «", "Markiro · «") + p.name + t("» · 1 площадка", "» · 1 site"),
    seats,
    t("Лицензия на год — ", "Annual licence — ") + money(p.pricePerYear),
  ];
  if (line)
    summary.push(
      t("Линия с местом — ", "Line with one seat — ") +
        money(EXTRAS.line) +
        t(" в год", " per year"),
    );
  if (seatCount)
    summary.push(
      t("Доп. места — ", "Extra seats — ") +
        seatCount +
        " × " +
        money(EXTRAS.seat) +
        t(" в год", " per year"),
    );
  summary.push(t("Логотип — ", "Logo — ") + logoText);
  summary.push(
    t("Обмен с ЧЗ — ", "Chestny ZNAK integration — ") +
      (add
        ? money(extra) + t(" в год", " per year")
        : p.code === "start"
          ? t("не подключён", "off")
          : t("включён", "included")),
  );
  const sums = [
    t("Первый год — ", "First year — ") + money(annual + once) + travel,
    t("Продление — ", "Annual renewal — ") + money(annual) + t(" в год", " per year"),
  ];
  const body = [
    ...summary,
    t("Прошу выставить счёт на ", "Please issue an invoice for ") + money(annual) + ".",
    once
      ? t("Запуск — ", "Setup — ") +
        SETUP_LABELS[i]?.toLocaleLowerCase(locale) +
        ", " +
        money(once) +
        travel +
        t(". Прошу согласовать отдельно.", ". Please confirm separately.")
      : t("Самостоятельный запуск — 0 ₽.", "Self-service setup — 0 RUB."),
    ...sums,
  ].join("\n");
  const neutral = [
    ...summary,
    p.features[2],
    t("Запуск разово · ", "One-time setup · ") + SETUP_LABELS[i] + " — " + money(once) + travel,
    ...sums,
    t("Без НДС и оборудования.", "Excludes VAT and equipment."),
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
