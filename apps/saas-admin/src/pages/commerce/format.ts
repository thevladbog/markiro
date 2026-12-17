import { useTranslation } from "react-i18next";

export function useCommerceFormat() {
  const { i18n } = useTranslation();
  const locale = i18n.language.startsWith("en") ? "en-GB" : "ru-RU";
  const rub = new Intl.NumberFormat(locale, { style: "currency", currency: "RUB" });
  const day = new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Europe/Moscow",
  });
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Moscow",
  });
  return {
    money: (value: string) =>
      /^\d{1,12}([.,]\d{1,2})?$/.test(value) ? rub.format(Number(value.replace(",", "."))) : value,
    date: (value: string | null) =>
      value && Number.isFinite(Date.parse(value)) ? day.format(new Date(value)) : "—",
    time: (value: string) => clock.format(new Date(value)),
  };
}

// API money is a decimal string with exactly two fraction digits.
export function compareReceipt(remaining: string, amount: string) {
  const difference = BigInt(remaining.replace(".", "")) - BigInt(amount.replace(".", ""));
  const absolute = difference < 0n ? -difference : difference;
  return {
    kind: difference > 0n ? "short" : difference < 0n ? "excess" : "exact",
    amount: `${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`,
  };
}
