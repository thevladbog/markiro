import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router";

import { PageHeader } from "@markiro/ui";

import { useOfficeSession } from "../office-session.js";
import { ABOUT_SECTIONS } from "./sections.js";

function sectionId(hash: string) {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return "";
  }
}

/** Keep deep links from banners and retain work in visited sections, including an update in progress. */
export function AboutPage() {
  const { t } = useTranslation();
  const role = useOfficeSession().user.role;
  const sections = ABOUT_SECTIONS.filter((section) => section.roles.includes(role));
  const location = useLocation();
  const requested = sectionId(location.hash);
  const active = sections.find(({ id }) => id === requested)?.id ?? sections[0]?.id;
  const [visited, setVisited] = useState<readonly string[]>([]);
  if (active && !visited.includes(active)) setVisited([...visited, active]);
  useEffect(() => {
    if (active && requested === active)
      document.getElementById(active)?.focus({ preventScroll: true });
  }, [active, requested, location.key]);
  return (
    <>
      <PageHeader title={t("office.about.title")} description={t("office.about.subtitle")} />
      <nav aria-label={t("office.about.toc")}>
        <ul className="office-toc">
          {sections.map((section) => (
            <li key={section.id}>
              <Link
                to={`#${section.id}`}
                aria-controls={section.id}
                {...(active === section.id ? { "aria-current": "location" } : {})}
              >
                {t(section.titleKey)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {sections.map(({ id, Component }) => (
        <div
          key={id}
          id={id}
          hidden={id !== active}
          tabIndex={-1}
          className="office-stack office-about-section"
        >
          {visited.includes(id) && <Component />}
        </div>
      ))}
    </>
  );
}
