import i18n, { type BackendModule } from "i18next";
import { initReactI18next } from "react-i18next";

import ru from "./ru.json";

export const SUPPORTED_LANGUAGES = ["ru", "en"] as const;

function syncDocumentLanguage(language: string) {
  if (typeof document !== "undefined") {
    document.documentElement.lang = language.startsWith("en") ? "en" : "ru";
  }
}

i18n.on("languageChanged", syncDocumentLanguage);

const translations: BackendModule = {
  type: "backend",
  init: () => undefined,
  read(language, namespace, done) {
    if (language !== "en" || namespace !== "translation") {
      done(new Error("Unsupported translation resource"), false);
      return;
    }
    void import("./en.json").then(
      ({ default: messages }) => done(null, messages),
      (error: Error) => done(error, false),
    );
  },
};

void i18n
  .use(translations)
  .use(initReactI18next)
  .init({
    resources: { ru: { translation: ru } },
    partialBundledLanguages: true,
    lng: "ru",
    fallbackLng: "ru",
    interpolation: { escapeValue: false },
    returnEmptyString: false,
  });

export default i18n;
