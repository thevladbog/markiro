import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { Badge, Button } from "@markiro/ui";

import type { OfficeShift } from "../../host/protocol.js";
import { useOfficeMutation } from "../office-query.js";
import { Contour } from "./Contour.js";
import { useChzAccess } from "./access.js";
import { useOfficeSession } from "../office-session.js";
import { chzErrorCode, readChzConnection, useChzConnectionKey } from "./connection.js";
import { chzProblemsHref, codeCheckQueryKey, useChzCodeCheckSummaries } from "./code-checks.js";

export function ChzCodeCheckBadge({
  shift,
  batch,
  inline = false,
}: {
  inline?: boolean;
  shift: Pick<OfficeShift, "id" | "number">;
  batch?: readonly string[] | undefined;
}) {
  const { t } = useTranslation();
  const { user } = useOfficeSession();
  const settingsKey = useChzConnectionKey();
  const connection = readChzConnection(settingsKey);
  const environment = connection?.environment ?? "production";
  const { data, isError } = useChzCodeCheckSummaries(batch ?? [shift.id], environment);
  const summary = data?.[shift.id];
  const queries = useQueryClient();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number; above: boolean } | null>(
    null,
  );
  const run = useOfficeMutation(async (api, token, options: NonNullable<typeof connection>) => {
    try {
      return await api.runChzCodeCheck(token, options, shift.id);
    } finally {
      void queries.invalidateQueries({ queryKey: codeCheckQueryKey });
    }
  });
  const state = summary?.state ?? "unchecked";
  const label = t(`office.chz.codeCheck.state.${state}`);
  const tone = state === "passed" ? "ok" : state === "problems" ? "error" : "neutral";
  const access = useChzAccess();
  const canRun = access.allowed && user.role === "admin";
  const open = position !== null;
  const clearHide = () => {
    if (hideTimer.current !== null) clearTimeout(hideTimer.current);
  };
  const delayHide = () => {
    clearHide();
    hideTimer.current = setTimeout(() => {
      if (!popover.current?.contains(document.activeElement)) setPosition(null);
    }, 220);
  };
  const show = () => {
    clearHide();
    const rect = trigger.current?.getBoundingClientRect();
    if (rect === undefined) return;
    const above =
      window.innerHeight - rect.bottom < 240 && rect.top > window.innerHeight - rect.bottom;
    setPosition({
      top: above ? rect.top : rect.bottom,
      left: Math.max(12, Math.min(rect.left, window.innerWidth - 296)),
      above,
    });
  };

  useEffect(
    () => () => {
      if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      const target = event.target;
      if (
        !(target instanceof Node) ||
        (!trigger.current?.contains(target) && !popover.current?.contains(target))
      ) {
        setPosition(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (popover.current?.contains(document.activeElement)) trigger.current?.focus();
      setPosition(null);
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);

  const failure = run.isError ? chzErrorCode(run.error) : summary?.failure;
  const finished =
    summary?.finishedAt === null || summary?.finishedAt === undefined
      ? null
      : new Date(summary.finishedAt);
  const details = (
    <>
      <div>
        <div className="chz-check-heading">
          <strong>
            {t(inline ? "office.chz.codeCheck.shortTitle" : "office.chz.codeCheck.title")}
          </strong>
          {inline && <Badge tone={tone}>{label}</Badge>}
          <Contour environment={environment} />
        </div>
        <div className="chz-check-details" aria-live="polite">
          <span>{t("office.chz.codeCheck.scope")}</span>
          <span>
            {t(`office.chz.codeCheck.detail.${isError ? "unavailable" : state}`, {
              total: summary?.total ?? 0,
              problems: summary?.problems ?? 0,
              unverified: summary?.unverified ?? 0,
            })}
          </span>
          {finished !== null && Number.isFinite(finished.getTime()) && (
            <span>
              {t("office.chz.codeCheck.updated", {
                time: new Intl.DateTimeFormat("ru", {
                  dateStyle: "short",
                  timeStyle: "short",
                }).format(finished),
              })}
            </span>
          )}
          {failure !== null && failure !== undefined && (
            <span>
              {t(`office.chz.codeCheck.failure.${failure}`, {
                defaultValue: t(`office.chz.errors.${failure}`, {
                  defaultValue: t("office.chz.codeCheck.failure.generic"),
                }),
              })}
            </span>
          )}
          {run.isSuccess && !run.data && state !== "running" && (
            <span>{t("office.chz.codeCheck.noClaim")}</span>
          )}
        </div>
      </div>
      <div className="shift-chz__actions">
        {state === "problems" && (
          <Link to={chzProblemsHref(shift.id, shift.number, environment)}>
            {t("office.chz.codeCheck.filter")}
          </Link>
        )}
        {canRun &&
          (connection === null ? (
            <Link to="/chz">{t("office.chz.codeCheck.configure")}</Link>
          ) : (
            <Button
              variant="secondary"
              size="compact"
              disabled={run.isPending || state === "running"}
              onClick={() => run.mutate(connection)}
            >
              {t("office.chz.codeCheck.run")}
            </Button>
          ))}
        {inline && user.role !== "admin" && <span>{t("office.chz.codeCheck.admin")}</span>}
      </div>
    </>
  );
  if (inline) return <div className="shift-chz__check">{details}</div>;
  return (
    <>
      <Button
        variant="plain"
        ref={trigger}
        className="chz-check-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onMouseEnter={show}
        onMouseLeave={delayHide}
        onClick={(event) => {
          show();
          if (event.detail === 0) requestAnimationFrame(() => popover.current?.focus());
        }}
      >
        <Badge tone={tone}>{label}</Badge>
      </Button>
      {position !== null &&
        createPortal(
          <div
            id={id}
            ref={popover}
            className="chz-check-popover office-stack"
            role="dialog"
            aria-label={t("office.chz.codeCheck.title")}
            tabIndex={-1}
            style={{
              top: position.top,
              left: position.left,
              translate: position.above ? "0 -100%" : undefined,
            }}
            onClick={(event) => event.stopPropagation()}
            onMouseEnter={clearHide}
            onMouseLeave={delayHide}
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(event.relatedTarget) &&
                event.relatedTarget !== trigger.current
              ) {
                setPosition(null);
              }
            }}
          >
            {details}
            {user.role === "admin" && !access.pending && access.notice}
          </div>,
          trigger.current?.closest("[aria-modal='true']") ?? document.body,
        )}
    </>
  );
}
