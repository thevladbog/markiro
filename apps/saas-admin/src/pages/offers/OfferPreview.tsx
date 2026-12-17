import type { OfferPreview as Preview } from "@markiro/platform-contracts";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Alert, Button } from "@markiro/ui";
import { useTranslation } from "react-i18next";
import { previewOffer } from "./api.js";
import { offerErrorKey } from "./offerPresentation.js";

export function OfferPreview({
  offerId,
  onPreview,
  onInvalidate,
}: {
  offerId: string;
  onPreview: (preview: Preview) => void;
  onInvalidate: () => void;
}) {
  const { t } = useTranslation();
  const preview = useMutation({ mutationFn: () => previewOffer(offerId), onSuccess: onPreview });
  return (
    <>
      <Button
        variant={preview.data ? "secondary" : "primary"}
        loading={preview.isPending}
        onClick={() => {
          onInvalidate();
          preview.mutate();
        }}
      >
        {t(
          preview.data || preview.error
            ? "offerWorkspace.refreshPreview"
            : "offerWorkspace.preview",
        )}
      </Button>
      {preview.error && <Alert tone="error">{t(offerErrorKey(preview.error))}</Alert>}
    </>
  );
}

export function OfferPreviewFrame({ preview }: { preview: Preview }) {
  const { t } = useTranslation();
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.focus();
  }, [preview]);
  return (
    <section
      ref={section}
      tabIndex={-1}
      className="offer-preview"
      aria-labelledby="offer-preview-title"
    >
      <header>
        <h2 id="offer-preview-title">{t("offerWorkspace.previewTitle")}</h2>
        <a className="commerce-link" href="#offer-actions">
          {t("offerWorkspace.backToActions")}
        </a>
      </header>
      <Alert tone="info">{t("offerWorkspace.draftNotice")}</Alert>
      <p className="document-note" id="offer-preview-scroll-hint">
        {t("offerWorkspace.previewScrollHint")}
      </p>
      <iframe
        title={t("offerWorkspace.previewTitle")}
        aria-describedby="offer-preview-scroll-hint"
        sandbox=""
        srcDoc={preview.html}
      />
    </section>
  );
}
