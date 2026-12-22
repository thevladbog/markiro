/**
 * Published prices of «Маркиро Автоном», per site and year, without VAT (the seller
 * is on НПД). Source: spec `2026-10-20-standalone-download-trial-pricing-design.md`,
 * sections 3.2–3.5. The home page, /stoimost/ and the Product/Offer JSON-LD all read
 * this module, so a price changes in one place.
 */

export const TARIFF_CODES = ["start", "line", "workshop", "plant"] as const;
export type TariffCode = (typeof TARIFF_CODES)[number];

export interface Tariff {
  readonly code: TariffCode;
  readonly name: string;
  readonly audience: string;
  readonly baseSeats: number;
  readonly offer: string;
  readonly action: string;
  /** Yearly price in roubles; `null` for «Завод», which is priced on request. */
  readonly pricePerYear: number | null;
  /** The «from» price used in structured data and comparisons when `pricePerYear` is null. */
  readonly priceFrom: number;
  /** Used in the comparison grid and the printable estimate. */
  readonly features: readonly [
    lines: string,
    places: string,
    office: string,
    exchange: string,
    support: string,
  ];
  readonly recommended?: true;
}

const RUB = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0, useGrouping: true });
export const EXTRAS = { exchange: 18_000, seat: 30_000, line: 60_000, logo: 15_000 } as const;
export const SETUP = [0, 30_000, 90_000] as const;
export const SETUP_LABELS = ["Самостоятельно", "Удалённо", "С выездом"] as const;
export const annualCost = (value: number) => formatRoubles(value) + " ₽/год";
export const money = (value: number) => RUB.format(value) + " ₽";

export const TARIFFS: readonly Tariff[] = [
  {
    code: "start",
    name: "Старт",
    audience: "Станция на ПК или один ТСД",
    baseSeats: 1,
    action: "Выбрать «Старт»",
    offer: "Одна станция или один ТСД. Два пользователя офиса.",
    pricePerYear: 60_000,
    priceFrom: 60_000,
    features: [
      "1 линия",
      "1 рабочее место",
      "2 пользователя офиса",
      `Обмен с ЧЗ · ${money(EXTRAS.exchange)} в год`,
      "Ответ поддержки в течение двух рабочих дней",
    ],
  },
  {
    code: "line",
    name: "Линия",
    audience: "Станция на ПК и ТСД",
    baseSeats: 2,
    action: "Выбрать «Линию»",
    offer: "Станция на ПК и ТСД на одной линии. До трёх пользователей офиса.",
    pricePerYear: 120_000,
    priceFrom: 120_000,
    features: [
      "1 линия",
      "2 рабочих места",
      "3 пользователя офиса",
      "Обмен с ЧЗ включён",
      "Ответ поддержки в тот же рабочий день",
    ],
    recommended: true,
  },
  {
    code: "workshop",
    name: "Цех",
    audience: "До 4 линий с дополнением",
    baseSeats: 5,
    action: "Выбрать «Цех»",
    offer:
      "До трёх линий, пять рабочих мест и десять пользователей офиса. Логотип на этикетках и формах включён.",
    pricePerYear: 240_000,
    priceFrom: 240_000,
    features: [
      "До 3 линий",
      "5 рабочих мест",
      "10 пользователей офиса",
      "Обмен с ЧЗ включён",
      "Ответ поддержки в тот же рабочий день",
    ],
  },
  {
    code: "plant",
    name: "Завод",
    audience: "Индивидуальные условия",
    baseSeats: 0,
    action: "Обсудить условия",
    offer:
      "Согласуем количество линий, станций, терминалов и сотрудников офиса. Обсудим запуск на площадке и условия поддержки.",
    pricePerYear: null,
    priceFrom: 400_000,
    features: [
      "От 4 линий",
      "Места по договору",
      "Офис по договору",
      "Обмен с ЧЗ включён",
      "Срок ответа поддержки по договору",
    ],
  },
];

export function findTariff(code: TariffCode): Tariff {
  const tariff = TARIFFS.find((candidate) => candidate.code === code);
  if (tariff === undefined) throw new Error(`Unknown tariff ${code}`);
  return tariff;
}

/** Seats left in the «first 10 sites» offer. Edited by hand as sites sign up. */
export const FIRST_SITES_SEATS_LEFT = 10;
export const FIRST_SITES_DISCOUNT_PERCENT = 30;

export interface PriceLine {
  readonly name: string;
  readonly price: string;
  readonly note: string;
}

export const ADDONS: readonly PriceLine[] = [
  {
    name: "Прямой обмен с «Честным знаком»",
    price: annualCost(EXTRAS.exchange),
    note: `На «Старте» с обменом — ${money(findTariff("start").priceFrom + EXTRAS.exchange)} в год за площадку. С «Линии» обмен включён. Операции зависят от товарной группы.`,
  },
  {
    name: "Рабочее место",
    price: annualCost(EXTRAS.seat),
    note: "Ещё одна станция или один ТСД.",
  },
  {
    name: "Линия с рабочим местом",
    price: annualCost(EXTRAS.line),
    note: "Новая линия в программе и станция для неё.",
  },
  {
    name: "Логотип для «Линии»",
    price: annualCost(EXTRAS.logo),
    note: "Ваш логотип на этикетках коробов и печатных формах. В «Цехе» уже включён.",
  },
];

export const LAUNCH_OPTIONS: readonly PriceLine[] = [
  {
    name: "Самостоятельно",
    price: "0 ₽",
    note: "Инструкции, демо-данные и один бесплатный созвон в пробный период.",
  },
  {
    name: "Удалённый запуск",
    price: money(SETUP[1]),
    note: "Установка главного ПК, станции и ТСД, шаблон этикетки и первая смена по видеосвязи.",
  },
  {
    name: "Запуск на площадке",
    price: money(SETUP[2]) + " + дорога",
    note: "Два дня на вашем производстве: оборудование, сеть, обучение операторов.",
  },
];

/** Short rules under the home page price grid. */
export const PRICE_TERMS: readonly string[] = [
  "Цены за площадку в год, без НДС.",
  "Оплата по счёту; договор-оферта.",
  "При переходе на другой тариф остаток засчитывается.",
  "После срока смена не прерывается: данные и выгрузки доступны.",
];

/** «120 000» with a regular space, so monospace digits line up and copy-paste stays plain. */
export function formatRoubles(value: number): string {
  return RUB.format(value).replace(/\s/g, " ");
}

export function monthlyEquivalent(pricePerYear: number): number {
  return Math.round(pricePerYear / 12);
}

export function discountedFirstYear(pricePerYear: number): number {
  return Math.round((pricePerYear * (100 - FIRST_SITES_DISCOUNT_PERCENT)) / 100);
}
