import { WrappingInput } from "../../components/WrappingInput.js";
import {
  cancelLinkEdit$,
  linkDialogState$,
  updateLink$,
  useCellValue,
  usePublisher,
} from "@mdxeditor/editor";
import { Button, Input, SidePanel } from "@markiro/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";

function readText(data: FormData, key: string) {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}
export function OfferLinkDialog() {
  const link = useCellValue(linkDialogState$);
  const cancel = usePublisher(cancelLinkEdit$);
  const update = usePublisher(updateLink$);
  const { t } = useTranslation();
  const [invalid, setInvalid] = useState(false);
  if (link.type !== "edit") return <></>;

  const close = () => {
    setInvalid(false);
    cancel();
  };
  return (
    <SidePanel
      open
      className="document-editor-panel"
      size="compact"
      title={t(link.initialUrl ? "documents.link.edit" : "documents.link.create")}
      closeLabel={t("offerWorkspace.close")}
      onClose={close}
    >
      <form
        className="offer-link-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const data = new FormData(event.currentTarget);
          const url = readText(data, "url");
          if (
            !URL.canParse(url) ||
            !["https:", "http:", "mailto:"].includes(new URL(url).protocol)
          ) {
            setInvalid(true);
            return;
          }
          setInvalid(false);
          update({
            url,
            text: link.withAnchorText ? readText(data, "text") : undefined,
            title: link.title,
          });
        }}
      >
        <Input
          name="url"
          type="url"
          label={t("documents.link.url")}
          defaultValue={link.url}
          onChange={() => setInvalid(false)}
          {...(invalid ? { error: t("documents.link.invalid") } : {})}
        />
        {link.withAnchorText && (
          <WrappingInput name="text" label={t("documents.link.text")} defaultValue={link.text} />
        )}
        <Button type="submit">{t("documents.link.save")}</Button>
        <Button type="button" variant="secondary" onClick={close}>
          {t("documents.link.cancel")}
        </Button>
        {link.initialUrl && (
          <Button
            type="button"
            variant="destructive"
            onClick={() => {
              setInvalid(false);
              update({ url: "", title: undefined, text: undefined });
            }}
          >
            {t("documents.link.remove")}
          </Button>
        )}
      </form>
    </SidePanel>
  );
}
