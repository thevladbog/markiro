import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  BoldItalicUnderlineToggles,
  CreateLink,
  headingsPlugin,
  InsertTable,
  linkPlugin,
  linkDialogPlugin,
  listsPlugin,
  ListsToggle,
  MDXEditor,
  realmPlugin,
  translation$,
  type Translation,
  tablePlugin,
  toolbarPlugin,
  UndoRedo,
} from "@mdxeditor/editor";
import "@mdxeditor/editor/style.css";
import { OfferLinkDialog } from "./OfferLinkDialog.js";

// MDXEditor reads its initial translation once. Publish locale changes without
// remounting the editor and losing the current selection and undo history.
const editorLanguage = realmPlugin<Translation>({
  update(realm, translate) {
    if (translate) realm.pub(translation$, translate);
  },
});

export interface OfferTermsEditorProps {
  value: string | null;
  onChange: (markdown: string) => void;
  label: string;
  error?: string;
  readOnly?: boolean;
}

export function OfferTermsEditor({
  value,
  onChange,
  label,
  error,
  readOnly = false,
}: OfferTermsEditorProps) {
  const { t, i18n } = useTranslation();
  const translate = useCallback<Translation>(
    (key, defaultValue, values) => {
      if (key === "contentArea.editableMarkdown") return label;
      return t(`documents.editor.${key}`, {
        defaultValue,
        ...values,
        fallbackLng: false,
        lng: i18n.language,
      });
    },
    [t, label, i18n.language],
  );
  const errorId = "offer-terms-error";
  const helpId = "offer-terms-help";

  return (
    <section className="offer-terms-editor" aria-labelledby="offer-terms-heading">
      <div className="offer-terms-editor__heading">
        <h2 id="offer-terms-heading">{label}</h2>
        <p id={helpId}>{t("documents.termsHelp")}</p>
      </div>
      <MDXEditor
        className="document-markdown"
        contentEditableClassName="document-markdown__text"
        translation={translate}
        markdown={value ?? ""}
        readOnly={readOnly}
        onChange={onChange}
        plugins={[
          editorLanguage(translate),
          headingsPlugin({ allowedHeadingLevels: [1, 2, 3] }),
          listsPlugin(),
          linkPlugin(),
          linkDialogPlugin({ LinkDialog: OfferLinkDialog }),
          tablePlugin(),
          toolbarPlugin({
            toolbarContents: () => (
              <>
                <UndoRedo />
                <BoldItalicUnderlineToggles />
                <ListsToggle />
                <CreateLink />
                <InsertTable />
              </>
            ),
          }),
        ]}
        aria-describedby={error ? `${helpId} ${errorId}` : helpId}
      />
      {error ? (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
