import { TARIFFS_EN } from "./autonom-en";
import {
  findTariff,
  formatRoubles,
  money,
  SETUP_LABELS,
  TARIFFS,
  type Tariff,
  type TariffCode,
} from "./pricing";
import type { Locale } from "./pages";

export function translate(locale: Locale) {
  return (ru: string, en: string) => (locale === "en" ? en : ru);
}

export function homeLocale(locale: Locale) {
  const en = locale === "en";
  const localize = (plan: Tariff): Tariff => (en ? { ...plan, ...TARIFFS_EN[plan.code] } : plan);
  return {
    en,
    t: translate(locale),
    money: en ? (value: number) => formatRoubles(value) + " RUB" : money,
    setupLabels: en ? ["Self-service", "Remote", "On-site"] : SETUP_LABELS,
    tariffs: TARIFFS.map(localize),
    findTariff: (code: TariffCode) => localize(findTariff(code)),
  };
}
