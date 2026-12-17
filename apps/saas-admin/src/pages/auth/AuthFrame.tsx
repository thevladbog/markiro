import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Card, type Theme, useTheme } from "@markiro/ui";

import { MarkiroLogo } from "../../components/MarkiroLogo.js";

import "./auth.css";

const NEXT_THEME: Record<Theme, Theme> = {
  system: "light",
  light: "dark",
  dark: "system",
};

const THEME_KEY: Record<Theme, string> = {
  system: "auth.frame.themeSystem",
  light: "auth.frame.themeLight",
  dark: "auth.frame.themeDark",
};

export function AuthFrame({
  title,
  description,
  children,
  wide = false,
  pending = false,
}: {
  title?: string;
  description?: string | undefined;
  children: ReactNode;
  wide?: boolean;
  pending?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  return (
    <div className="saas-admin auth-page">
      {pending ? null : (
        <>
          <a className="skip-link" href="#main-content">
            {t("shell.skip")}
          </a>
          <aside className="auth-controls" aria-label={t("auth.frame.brandRegion")}>
            <div className="language-switch" role="group" aria-label={t("shell.language")}>
              {(["ru", "en"] as const).map((language) => (
                <button
                  type="button"
                  key={language}
                  lang={language}
                  aria-pressed={i18n.language.startsWith(language)}
                  onClick={() => void i18n.changeLanguage(language)}
                >
                  {language.toUpperCase()}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="auth-theme"
              onClick={() => setTheme(NEXT_THEME[theme])}
              aria-label={t("auth.frame.toggleTheme", { theme: t(THEME_KEY[theme]) })}
            >
              {t(THEME_KEY[theme])}
            </button>
          </aside>
        </>
      )}
      <main className="auth-main" id="main-content" tabIndex={-1}>
        <Card className={wide ? "auth-panel auth-panel--wide" : "auth-panel"}>
          <MarkiroLogo className="auth-logo" />
          {title ? (
            <div className="auth-copy">
              <h1>{title}</h1>
              {description ? <p>{description}</p> : null}
            </div>
          ) : null}
          {children}
        </Card>
      </main>
    </div>
  );
}
