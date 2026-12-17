import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "@markiro/ui";

import i18n from "../src/i18n/index.js";
import { OfferLinkDialog } from "../src/pages/offers/OfferLinkDialog.js";
import { OfferTermsEditor } from "../src/pages/offers/OfferTermsEditor.js";

const link = vi.hoisted(() => ({ save: vi.fn(), cancel: vi.fn() }));
vi.mock("@mdxeditor/editor", () => ({
  MDXEditor: ({ markdown, onChange }: { markdown: string; onChange: (value: string) => void }) => (
    <button type="button" aria-label="editor" onClick={() => onChange("# Условия\n\n**Оплата**")}>
      {markdown}
    </button>
  ),
  useCellValue: () => ({ type: "edit", url: "", title: "", text: "", withAnchorText: true }),
  linkDialogState$: "state",
  cancelLinkEdit$: link.cancel,
  updateLink$: link.save,
  usePublisher: (fn: unknown) => fn,
  realmPlugin: () => () => ({}),
  headingsPlugin: () => ({}),
  listsPlugin: () => ({}),
  linkDialogPlugin: vi.fn(() => ({})),
  linkPlugin: () => ({}),
  tablePlugin: () => ({}),
  toolbarPlugin: () => ({}),
  UndoRedo: () => null,
  BoldItalicUnderlineToggles: () => null,
  ListsToggle: () => null,
  CreateLink: () => null,
  InsertTable: () => null,
}));

afterEach(cleanup);

describe("OfferTermsEditor", () => {
  it("edits a link in its own form without submitting the enclosing offer", async () => {
    await i18n.changeLanguage("ru");
    const submit = vi.fn();
    const user = (await import("@testing-library/user-event")).default.setup();
    render(
      <ThemeProvider>
        <form onSubmit={submit}>
          <OfferLinkDialog />
        </form>
      </ThemeProvider>,
    );
    const url = screen.getByRole("textbox", { name: "Адрес ссылки" });
    await user.type(url, "bad:link");
    await user.click(screen.getByRole("button", { name: "Сохранить ссылку" }));
    expect(link.save).not.toHaveBeenCalled();
    await user.clear(url);
    await user.type(url, "https://example.org");
    const text = screen.getByRole("textbox", { name: "Текст ссылки" });
    await user.click(text);
    await user.paste("Условия\nсотрудничества");
    expect(text).toHaveProperty("value", "Условия сотрудничества");
    await user.keyboard("{Enter}");
    expect(submit).not.toHaveBeenCalled();
    expect(link.save).toHaveBeenCalledWith({
      url: "https://example.org",
      text: "Условия сотрудничества",
      title: "",
    });
  });
  it("keeps offer terms keyboard-labelled and returns markdown", async () => {
    await i18n.changeLanguage("ru");
    const { linkDialogPlugin } = await import("@mdxeditor/editor");
    const onChange = vi.fn();
    const user = (await import("@testing-library/user-event")).default.setup();
    render(
      <ThemeProvider>
        <OfferTermsEditor
          value={null}
          onChange={onChange}
          label="Условия сотрудничества"
          error="Проверьте текст"
        />
      </ThemeProvider>,
    );

    expect(screen.getByText("Условия сотрудничества")).toBeDefined();
    expect(linkDialogPlugin).toHaveBeenCalledWith(
      expect.objectContaining({ LinkDialog: OfferLinkDialog }),
    );
    expect(screen.getByText(/Изображения и HTML/)).toBeDefined();
    expect(screen.getByText("Проверьте текст")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "editor" }));
    expect(onChange).toHaveBeenCalledWith("# Условия\n\n**Оплата**");
  });
});
