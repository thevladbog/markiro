import { useTranslation } from "react-i18next";

export function useDocumentCalendar() {
  const { t, i18n } = useTranslation();
  return {
    locale: i18n.language,
    placeholder: t("reports.calendar.placeholder"),
    clearLabel: t("reports.calendar.clear"),
    calendarLabel: t("reports.calendar.title"),
    previousMonthLabel: t("reports.calendar.previousMonth"),
    nextMonthLabel: t("reports.calendar.nextMonth"),
  };
}
