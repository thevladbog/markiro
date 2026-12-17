import { expect, it } from "vitest";

import i18n from "../src/i18n/index.js";

it("starts with Russian only and loads the English translations on demand", async () => {
  expect(i18n.t("panelState.loading")).toBe("Загрузка");
  expect(i18n.hasResourceBundle("en", "translation")).toBe(false);

  await i18n.changeLanguage("en");
  expect(document.documentElement.lang).toBe("en");
  expect(i18n.t("panelState.loading")).toBe("Loading");
  const english = i18n.getResourceBundle("en", "translation");

  await i18n.changeLanguage("ru");
  expect(document.documentElement.lang).toBe("ru");
  expect(i18n.t("panelState.loading")).toBe("Загрузка");
  expect(i18n.getResourceBundle("en", "translation")).toBe(english);
});
