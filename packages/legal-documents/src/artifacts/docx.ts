import { renderLiteralDataMatrixSvg } from "@markiro/domain/artifacts";
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  HeightRule,
  ImageRun,
  LevelFormat,
  PageBreak,
  PageNumber,
  Paragraph,
  Packer,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
  type FileChild,
  type IStylesOptions,
} from "docx";
import { unzipSync, zipSync } from "fflate";

import { OPERATOR_PROFILES } from "../operator.js";
import { formatLegalEffectiveDate } from "../identity.js";
import {
  findLegalDocument,
  findLegalRelease,
  legalDocumentKind,
  requireLegalContent,
} from "../registry.js";
import type {
  LegalBlock,
  LegalDocumentLocaleContent,
  LegalLocale,
  LegalOperatorProfileId,
} from "../types.js";
import type {
  BilingualContent,
  BilingualSection,
} from "../documents/tenant-agreement-bilingual.js";
import {
  MARKIRO_COLORS,
  prepareDataMatrixMedia,
  renderMarkiroSymbolPng,
  renderMarkiroSymbolSvg,
} from "./brand.js";
import { isLegacyUpdateFieldsRelease } from "./legacy-update-fields.js";
import { isLegacyWordmarkRelease } from "./legacy-wordmark.js";
import { assertLegalArtifactRequest, type LegalArtifactRequest } from "./names.js";

const PAGE_WIDTH = 11906;
const PAGE_HEIGHT = 16838;
const PAGE_MARGIN = 1134;
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
const META_LABEL_WIDTH = 2835;
const META_VALUE_WIDTH = CONTENT_WIDTH - META_LABEL_WIDTH;
const HEADER_IDENTITY_WIDTH = 4535;
const HEADER_WORDMARK_WIDTH = CONTENT_WIDTH - HEADER_IDENTITY_WIDTH;
const FIRST_HEADER_HEIGHT = 520;
const DEFAULT_HEADER_HEIGHT = 400;
const FOOTER_HEIGHT = 620;
// 47 px at 96 DPI makes the inner 156/168 symbol 11.55 mm; the remaining
// 0.89 mm is the required external one-module quiet zone.
const DATA_MATRIX_IMAGE_SIZE = 47;
const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: MARKIRO_COLORS.paper } as const;
const TABLE_BORDERS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
  insideHorizontal: NO_BORDER,
  insideVertical: NO_BORDER,
} as const;

export interface LegalDocxAssets {
  readonly images?: ReadonlyMap<string, Uint8Array>;
}

// The page furniture only needs the printed identity, so a draft that is not
// yet a registry release can reuse the same header, footer and metadata table.
interface LegalDocxMeta {
  readonly code: string;
  readonly revision: string;
  readonly effectiveDate: string;
  readonly locale: LegalLocale;
  readonly verificationUrl: string;
}

/**
 * A document rendered in the Markiro house style that is not a published
 * release: no registry entry, no landing route and no artifact manifest. The
 * caller supplies the printed identity and the class label, so the reader can
 * tell a draft from `ПУБЛИЧНЫЙ ДОКУМЕНТ` at a glance.
 */
export interface LegalDocxDraft extends LegalDocxMeta {
  readonly classLabel: string;
  /**
   * Replaces `code · revision` in the page furniture. A contract is
   * identified by its own number; a document code and a revision are registry
   * concepts that do not apply to a one-off agreement.
   */
  readonly identityLabel?: string;
  /**
   * The metadata table states a document code, a revision and a verification
   * URL. A contract has none of those, and its own particulars already open
   * the document.
   */
  readonly showMetadata?: boolean;
  /**
   * The summary reads as catalogue copy describing the document. A contract
   * opens with its own particulars and its draft warning; a paragraph about
   * the document sitting above them is a second piece of meta-commentary. It
   * stays in the file properties either way.
   */
  readonly showSummary?: boolean;
  /**
   * Sets the wordmark on the baseline beside the symbol, where it reads as
   * having slipped below the mark. Only for releases published before the
   * header was corrected, which keep the bytes their revision pins. See
   * `legacy-wordmark.ts`.
   */
  readonly legacyWordmark?: boolean;
  /**
   * Keeps `w:updateFields` in the settings, which makes Word offer to update
   * fields every time the file opens. Only for releases whose DOCX was
   * published with it and keeps the bytes its revision pins. See
   * `legacy-update-fields.ts`.
   */
  readonly legacyUpdateFields?: boolean;
  readonly operatorProfileId: LegalOperatorProfileId;
  readonly content: LegalDocumentLocaleContent;
}

// Instruction screenshots render at the full text column: the A4 content
// width (11906 - 2 * 1134 twips) is ~642 px at 96 DPI; 600 px leaves slack
// for LibreOffice rounding during PDF export.
const INSTRUCTION_IMAGE_WIDTH = 600;
// A portrait screenshot (a handheld's screen) at the full column would run past
// the page; it renders at this height instead, its width following the ratio.
const INSTRUCTION_PORTRAIT_HEIGHT = 560;

const copy = {
  ru: {
    documentClass: "ПУБЛИЧНЫЙ ДОКУМЕНТ",
    code: "Код документа",
    revision: "Редакция",
    effectiveDate: "Действует с",
    language: "Язык",
    operator: "Оператор",
    contacts: "Контакты",
    verification: "Проверка редакции",
    page: "Страница",
    instructionClass: "РАБОЧАЯ ИНСТРУКЦИЯ",
    step: "Шаг",
    expected: "Ожидаемый результат",
    calloutInfo: "Примечание",
    calloutWarning: "Важно",
  },
  en: {
    documentClass: "PUBLIC DOCUMENT",
    code: "Document code",
    revision: "Revision",
    effectiveDate: "Effective from",
    language: "Language",
    operator: "Operator",
    contacts: "Contacts",
    verification: "Revision verification",
    page: "Page",
    instructionClass: "WORK INSTRUCTION",
    step: "Step",
    expected: "Expected result",
    calloutInfo: "Note",
    calloutWarning: "Important",
  },
} as const;

export async function renderLegalDocx(
  input: LegalArtifactRequest,
  assets: LegalDocxAssets = {},
): Promise<Uint8Array> {
  assertLegalArtifactRequest(input);
  const release = findLegalRelease(input.code, input.revision);
  const content = requireLegalContent(findLegalDocument(input.code, input.revision), input.locale);
  return renderLegalDocxDraft(
    {
      ...input,
      classLabel:
        legalDocumentKind(input.code) === "instruction"
          ? copy[input.locale].instructionClass
          : copy[input.locale].documentClass,
      operatorProfileId: release.operatorProfileId,
      legacyWordmark: isLegacyWordmarkRelease(input.code, input.revision),
      legacyUpdateFields: isLegacyUpdateFieldsRelease(input.code, input.revision),
      ...(content.printLayout === "compact"
        ? { showMetadata: false, showSummary: input.locale === "en" }
        : {}),
      content,
    },
    assets,
  );
}

export async function renderLegalDocxDraft(
  input: LegalDocxDraft,
  assets: LegalDocxAssets = {},
): Promise<Uint8Array> {
  const source = input.content;
  return renderLegalDocxShell(input, source.title, source.summary, (operator) => [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun(source.title)],
      spacing: { before: 220, after: 140 },
    }),
    ...(input.showSummary === false
      ? []
      : [
          new Paragraph({
            style: "DocumentSummary",
            children: [new TextRun(source.summary)],
            spacing: { after: 220 },
          }),
        ]),
    ...(input.showMetadata === false ? [] : [createMetadataTable(input, operator)]),
    ...source.sections.flatMap((section, index) => {
      let stepNumber = 0;
      return [
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          // The leading section already starts a page.
          pageBreakBefore: index > 0 && section.startsPage === true,
          children: [new TextRun(section.heading)],
        }),
        ...section.blocks.flatMap((block, blockIndex) => {
          if (block.kind === "step") {
            stepNumber += 1;
            return renderStep(block, stepNumber, input.locale, assets);
          }
          // A lead-in must not be stranded on the previous page when the
          // table it introduces — a form or a signature block — moves on.
          const keepWithTable = section.blocks[blockIndex + 1]?.kind === "table";
          return renderBlock(block, input.locale, keepWithTable);
        }),
      ];
    }),
  ]);
}

const BILINGUAL_GUTTER = 240;
const BILINGUAL_COLUMN_WIDTH = Math.floor((CONTENT_WIDTH - BILINGUAL_GUTTER) / 2);

export interface LegalDocxBilingual extends Omit<LegalDocxDraft, "content"> {
  readonly content: BilingualContent;
}

/**
 * The same document printed in two columns, Russian left and English right.
 * Sections flagged `bilingual: false` — the Russian accounting forms — take
 * the full width instead of sitting in a half column beside an empty one.
 */
export async function renderLegalDocxBilingual(
  input: LegalDocxBilingual,
  assets: LegalDocxAssets = {},
): Promise<Uint8Array> {
  const source = input.content;
  return renderLegalDocxShell(input, source.title.ru, source.summary.ru, (operator) => [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun(source.title.ru)],
      spacing: { before: 220, after: 40 },
    }),
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun(source.title.en)],
      spacing: { before: 0, after: 140 },
    }),
    ...(input.showSummary === false
      ? []
      : [
          new Paragraph({
            style: "DocumentSummary",
            children: [new TextRun(source.summary.ru)],
            spacing: { after: 40 },
          }),
          new Paragraph({
            style: "DocumentSummary",
            children: [new TextRun(source.summary.en)],
            spacing: { after: 220 },
          }),
        ]),
    ...(input.showMetadata === false ? [] : [createMetadataTable(input, operator)]),
    ...source.sections.flatMap((section, index) =>
      renderBilingualSection(
        section,
        index,
        input.locale,
        assets,
        source.sections[index + 1]?.startsPage === true,
      ),
    ),
  ]);
}

function renderBilingualSection(
  section: BilingualSection,
  index: number,
  locale: LegalLocale,
  _assets: LegalDocxAssets,
  breakFollows: boolean,
): readonly FileChild[] {
  for (const block of section.ru.blocks) {
    if (block.kind === "step") {
      // An instruction screenshot has no meaning in an 8 cm contract column,
      // and silently overflowing the column is worse than refusing.
      throw new Error(`Bilingual rendering does not support step blocks (${section.id})`);
    }
  }

  const width = section.bilingual ? BILINGUAL_COLUMN_WIDTH : CONTENT_WIDTH;

  const column = (
    heading: string,
    blocks: readonly LegalBlock[],
    language: LegalLocale = locale,
  ): readonly FileChild[] => [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      children: [new TextRun(heading)],
    }),
    ...blocks.flatMap((block, blockIndex) =>
      renderBlock(block, language, blocks[blockIndex + 1]?.kind === "table", width),
    ),
  ];

  const cell = (children: readonly FileChild[], size: number): TableCell =>
    new TableCell({
      verticalAlign: VerticalAlign.TOP,
      width: { size, type: WidthType.DXA },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      children: [...children],
    });

  const cells = section.bilingual
    ? [
        cell(column(section.ru.heading, section.ru.blocks), BILINGUAL_COLUMN_WIDTH),
        cell([new Paragraph({ children: [] })], BILINGUAL_GUTTER),
        cell(column(section.en.heading, section.en.blocks, "en"), BILINGUAL_COLUMN_WIDTH),
      ]
    : [cell(column(section.ru.heading, section.ru.blocks), CONTENT_WIDTH)];

  return [
    // A real page break also separates the adjacent tables. In Writer,
    // pageBreakBefore on an empty paragraph can produce an extra blank
    // sheet after a full-height bilingual row.
    ...(index > 0 && section.startsPage === true
      ? [new Paragraph({ spacing: { before: 0, after: 0 }, children: [new PageBreak()] })]
      : []),
    new Table({
      width: { size: CONTENT_WIDTH, type: WidthType.DXA },
      columnWidths: section.bilingual
        ? [BILINGUAL_COLUMN_WIDTH, BILINGUAL_GUTTER, BILINGUAL_COLUMN_WIDTH]
        : [CONTENT_WIDTH],
      layout: TableLayoutType.FIXED,
      borders: {
        top: NO_BORDER,
        bottom: NO_BORDER,
        left: NO_BORDER,
        right: NO_BORDER,
        insideHorizontal: NO_BORDER,
        insideVertical: NO_BORDER,
      },
      rows: [new TableRow({ children: cells })],
    }),
    // The next page-break paragraph already separates the two tables.
    // A second spacer can spill onto an otherwise empty page in Writer.
    ...(breakFollows ? [] : [new Paragraph({ spacing: { before: 0, after: 120 }, children: [] })]),
  ];
}

/**
 * The page furniture every legal document shares — styles, numbering, header,
 * footer, page size. Only the body differs between the single-column and the
 * bilingual renderer, so only the body is passed in.
 */
async function renderLegalDocxShell(
  input: LegalDocxMeta & {
    readonly classLabel: string;
    readonly operatorProfileId: LegalOperatorProfileId;
    readonly identityLabel?: string;
    readonly legacyWordmark?: boolean;
    readonly legacyUpdateFields?: boolean;
  },
  title: string,
  summary: string,
  // The metadata table reads the profile's literal values, so the widened
  // LegalOperatorProfile would not satisfy it.
  body: (operator: (typeof OPERATOR_PROFILES)[LegalOperatorProfileId]) => readonly FileChild[],
): Promise<Uint8Array> {
  const operator = OPERATOR_PROFILES[input.operatorProfileId];
  const markSvg = renderMarkiroSymbolSvg();
  const markPng = renderMarkiroSymbolPng();
  const dataMatrix = prepareDataMatrixMedia(renderLiteralDataMatrixSvg(input.verificationUrl));
  const classLabel = input.classLabel;

  const document = new Document({
    title,
    subject: `${input.code}/${input.revision}`,
    creator: "Markiro",
    lastModifiedBy: "Markiro legal artifact generator",
    description: summary,
    revision: 1,
    // docx writes `w:updateFields w:val="false"` for false, so the setting is
    // left out entirely unless a published release pins it.
    ...(input.legacyUpdateFields === true ? { features: { updateFields: true } } : {}),
    styles: createStyles(),
    numbering: {
      config: [
        {
          reference: "legal-bullets",
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: "•",
              alignment: AlignmentType.START,
              style: { paragraph: { indent: { left: 360, hanging: 240 } } },
            },
          ],
        },
        {
          reference: "legal-numbers",
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: "%1.",
              alignment: AlignmentType.START,
              style: { paragraph: { indent: { left: 420, hanging: 300 } } },
            },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          titlePage: true,
          page: {
            size: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
            margin: {
              top: PAGE_MARGIN,
              right: PAGE_MARGIN,
              bottom: PAGE_MARGIN,
              left: PAGE_MARGIN,
              header: 284,
              footer: 284,
              gutter: 0,
            },
          },
        },
        headers: {
          first: new Header({
            children: [createHeader(input, markSvg, markPng, FIRST_HEADER_HEIGHT, 24, classLabel)],
          }),
          default: new Header({
            children: [
              createHeader(input, markSvg, markPng, DEFAULT_HEADER_HEIGHT, 20, classLabel),
            ],
          }),
        },
        footers: {
          first: new Footer({
            children: [createFooter(input, dataMatrix)],
          }),
          default: new Footer({
            children: [createFooter(input, dataMatrix)],
          }),
        },
        children: [...body(operator)],
      },
    ],
  });

  return normalizeDocx(await Packer.toBuffer(document), input.effectiveDate);
}

function createStyles(): IStylesOptions {
  return {
    default: {
      document: {
        run: {
          font: "IBM Plex Sans",
          size: 20,
          color: MARKIRO_COLORS.ink,
        },
        paragraph: { spacing: { line: 260, after: 100 } },
      },
      title: {
        run: { font: "IBM Plex Sans", size: 40, bold: true, color: MARKIRO_COLORS.ink },
        paragraph: { spacing: { before: 0, after: 160 }, outlineLevel: 0 },
      },
      heading1: {
        run: { font: "IBM Plex Sans", size: 25, bold: true, color: MARKIRO_COLORS.ink },
        paragraph: { spacing: { before: 240, after: 90 }, keepNext: true, outlineLevel: 0 },
      },
      listParagraph: {
        run: { font: "IBM Plex Sans", size: 20, color: MARKIRO_COLORS.ink },
        paragraph: { spacing: { after: 70 } },
      },
    },
    paragraphStyles: [
      {
        id: "DocumentSummary",
        name: "Document Summary",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { font: "IBM Plex Sans", size: 21, color: MARKIRO_COLORS.muted },
        paragraph: { spacing: { line: 280 } },
      },
      {
        id: "MetaMono",
        name: "Metadata Mono",
        basedOn: "Normal",
        next: "Normal",
        run: { font: "IBM Plex Mono", size: 16, color: MARKIRO_COLORS.ink },
        paragraph: { spacing: { before: 0, after: 0, line: 220 } },
      },
      {
        id: "FurnitureMono",
        name: "Document Furniture Mono",
        basedOn: "Normal",
        next: "Normal",
        run: { font: "IBM Plex Mono", size: 14, color: MARKIRO_COLORS.ink },
        paragraph: { spacing: { before: 0, after: 0, line: 180 } },
      },
    ],
  };
}

function legalDocxIdentity(input: LegalDocxMeta & { readonly identityLabel?: string }): string {
  return input.identityLabel ?? `${input.code} · ${input.revision}`;
}

function createHeader(
  input: LegalDocxMeta & {
    readonly identityLabel?: string;
    readonly legacyWordmark?: boolean;
  },
  markSvg: string,
  markPng: Uint8Array,
  height: number,
  markSize: number,
  classLabel: string,
): Table {
  const localeWordmark = input.locale === "ru" ? "маркиро" : "MARKIRO";
  const centred = input.legacyWordmark !== true;
  return new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    columnWidths: [HEADER_WORDMARK_WIDTH, HEADER_IDENTITY_WIDTH],
    layout: TableLayoutType.FIXED,
    borders: TABLE_BORDERS,
    rows: [
      new TableRow({
        height: { value: height, rule: HeightRule.ATLEAST },
        children: [
          new TableCell({
            verticalAlign: VerticalAlign.CENTER,
            width: { size: HEADER_WORDMARK_WIDTH, type: WidthType.DXA },
            margins: { top: 40, bottom: 40, left: 40, right: 80 },
            borders: TABLE_BORDERS,
            children: [
              new Paragraph({
                spacing: { before: 0, after: 0 },
                children: [
                  createSvgImage(markSvg, markPng, markSize, "Markiro symbol"),
                  new TextRun({
                    text: centred ? ` ${localeWordmark}` : `  ${localeWordmark}`,
                    font: "IBM Plex Mono",
                    bold: true,
                    size: markSize === 28 ? 25 : 20,
                    // An inline image sits on the baseline, so a wordmark set
                    // beside it reads as having slipped below the symbol.
                    // Raising it by about a third of the symbol's height puts
                    // the two on a shared optical centre.
                    ...(centred ? { position: `${Math.round(markSize * 0.3)}pt` as const } : {}),
                    color: MARKIRO_COLORS.ink,
                  }),
                ],
              }),
            ],
          }),
          new TableCell({
            verticalAlign: VerticalAlign.CENTER,
            width: { size: HEADER_IDENTITY_WIDTH, type: WidthType.DXA },
            margins: { top: 40, bottom: 40, left: 80, right: 40 },
            borders: TABLE_BORDERS,
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                style: "FurnitureMono",
                children: [
                  new TextRun({ text: classLabel, bold: true }),
                  new TextRun({ text: ` · ${legalDocxIdentity(input)}` }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function createFooter(
  input: LegalDocxMeta & { readonly identityLabel?: string },
  dataMatrix: { readonly svg: string; readonly png: Uint8Array },
): Table {
  const labels = copy[input.locale];
  const effectiveDate = formatLegalEffectiveDate(input.effectiveDate, input.locale);
  return new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    columnWidths: [850, CONTENT_WIDTH - 850],
    layout: TableLayoutType.FIXED,
    borders: {
      ...TABLE_BORDERS,
      top: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
    },
    rows: [
      new TableRow({
        height: { value: FOOTER_HEIGHT, rule: HeightRule.ATLEAST },
        children: [
          new TableCell({
            verticalAlign: VerticalAlign.CENTER,
            width: { size: 850, type: WidthType.DXA },
            margins: { top: 40, bottom: 40, left: 40, right: 120 },
            borders: TABLE_BORDERS,
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 0, after: 0 },
                children: [
                  createSvgImage(
                    dataMatrix.svg,
                    dataMatrix.png,
                    DATA_MATRIX_IMAGE_SIZE,
                    "Verification Data Matrix",
                  ),
                ],
              }),
            ],
          }),
          new TableCell({
            verticalAlign: VerticalAlign.CENTER,
            width: { size: CONTENT_WIDTH - 850, type: WidthType.DXA },
            margins: { top: 40, bottom: 40, left: 100, right: 40 },
            borders: TABLE_BORDERS,
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                style: "FurnitureMono",
                children: [
                  new TextRun({
                    text: `${legalDocxIdentity(input)} · ${effectiveDate} · ${labels.page} `,
                    bold: true,
                  }),
                  new TextRun({ children: [PageNumber.CURRENT] }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function createSvgImage(
  svg: string,
  fallback: Uint8Array,
  size: number,
  description: string,
): ImageRun {
  return new ImageRun({
    type: "svg",
    data: new TextEncoder().encode(svg),
    fallback: { type: "png", data: fallback },
    transformation: { width: size, height: size },
    altText: { name: description, description, title: description },
  });
}

function createMetadataTable(
  input: LegalDocxMeta,
  operator: (typeof OPERATOR_PROFILES)[keyof typeof OPERATOR_PROFILES],
): Table {
  const labels = copy[input.locale];
  const effectiveDate = formatLegalEffectiveDate(input.effectiveDate, input.locale);
  const rows = [
    [labels.code, input.code],
    [labels.revision, input.revision],
    [labels.effectiveDate, effectiveDate],
    [labels.verification, input.verificationUrl],
    [labels.language, input.locale.toUpperCase()],
    [labels.operator, operator.name],
    [labels.contacts, `${operator.site} · ${operator.email} · ${operator.phone}`],
  ] as const;
  return new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    columnWidths: [META_LABEL_WIDTH, META_VALUE_WIDTH],
    layout: TableLayoutType.FIXED,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
      left: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
      right: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: MARKIRO_COLORS.line },
      insideVertical: { style: BorderStyle.SINGLE, size: 2, color: MARKIRO_COLORS.line },
    },
    rows: rows.map(
      ([label, value]) =>
        new TableRow({
          cantSplit: true,
          children: [
            new TableCell({
              verticalAlign: VerticalAlign.CENTER,
              width: { size: META_LABEL_WIDTH, type: WidthType.DXA },
              shading: { type: ShadingType.CLEAR, fill: MARKIRO_COLORS.paper },
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              children: [new Paragraph({ style: "MetaMono", children: [new TextRun(label)] })],
            }),
            new TableCell({
              verticalAlign: VerticalAlign.CENTER,
              width: { size: META_VALUE_WIDTH, type: WidthType.DXA },
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              children: [
                new Paragraph({
                  children: [new TextRun({ text: value, font: "IBM Plex Sans", size: 18 })],
                }),
              ],
            }),
          ],
        }),
    ),
  });
}

// Omitted rather than `keepNext: false`, so a block that does not precede a
// table renders exactly the bytes it did before this option existed.
function keepNextOn(apply: boolean): { readonly keepNext?: true } {
  return apply ? { keepNext: true } : {};
}

function renderBlock(
  block: LegalBlock,
  locale: LegalLocale,
  keepNext = false,
  contentWidth: number = CONTENT_WIDTH,
): readonly FileChild[] {
  const isLast = (index: number, length: number): boolean => index === length - 1;
  switch (block.kind) {
    case "paragraph":
      return [new Paragraph({ ...keepNextOn(keepNext), children: [new TextRun(block.text)] })];
    case "ordered-list":
    case "unordered-list":
      return block.items.map(
        (item, index) =>
          new Paragraph({
            style: "ListParagraph",
            numbering: {
              reference: block.kind === "ordered-list" ? "legal-numbers" : "legal-bullets",
              level: 0,
            },
            ...keepNextOn(keepNext && isLast(index, block.items.length)),
            children: [new TextRun(item)],
          }),
      );
    case "definition-list":
      return block.items.map(
        ({ term, detail }, index) =>
          new Paragraph({
            ...keepNextOn(keepNext && isLast(index, block.items.length)),
            children: [
              new TextRun({ text: term, bold: true }),
              new TextRun(" — "),
              new TextRun(detail),
            ],
          }),
      );
    case "table":
      return renderTable(block, keepNext, contentWidth);
    case "callout":
      return [
        new Paragraph({
          ...keepNextOn(keepNext),
          children: [
            new TextRun({
              text: `${block.tone === "warning" ? copy[locale].calloutWarning : copy[locale].calloutInfo}: `,
              bold: true,
            }),
            new TextRun(block.text),
          ],
        }),
      ];
    case "step":
      throw new Error("Step blocks are rendered with their section-scoped number");
  }
}

export function legalTableColumnWidths(
  columnCount: number,
  ratios: readonly number[] | undefined,
  // A bilingual document nests a table inside a half-width column, so the
  // available width is not always the A4 text column.
  contentWidth: number = CONTENT_WIDTH,
): readonly number[] {
  if (columnCount < 1) throw new Error("Legal table needs at least one column");
  if (!Number.isFinite(contentWidth) || contentWidth <= 0) {
    throw new Error("Legal table content width must be a positive number");
  }
  const effective = ratios ?? Array.from({ length: columnCount }, () => 1);
  if (effective.length !== columnCount) {
    throw new Error("Legal table column ratios must match the column count");
  }
  let total = 0;
  for (const ratio of effective) {
    if (!Number.isFinite(ratio) || ratio <= 0) {
      throw new Error("Legal table column ratios must be positive numbers");
    }
    total += ratio;
  }

  const widths: number[] = [];
  let assigned = 0;
  for (let index = 0; index < columnCount - 1; index += 1) {
    // Non-null: the loop stays inside `effective`, which has `columnCount` entries.
    const width = Math.round((contentWidth * (effective[index] as number)) / total);
    widths.push(width);
    assigned += width;
  }
  // The last column absorbs the rounding so the row always spans the text column.
  widths.push(contentWidth - assigned);
  return widths;
}

function renderTable(
  block: Extract<LegalBlock, { kind: "table" }>,
  keepNext = false,
  contentWidth: number = CONTENT_WIDTH,
): readonly FileChild[] {
  const widths = legalTableColumnWidths(block.columns.length, block.columnRatios, contentWidth);
  for (const row of block.rows) {
    if (row.length !== block.columns.length) {
      throw new Error("Legal table row does not match its column count");
    }
  }

  const cell = (text: string, width: number, header: boolean): TableCell =>
    new TableCell({
      verticalAlign: VerticalAlign.TOP,
      width: { size: width, type: WidthType.DXA },
      margins: { top: 80, bottom: 80, left: 120, right: 120 },
      ...(header ? { shading: { type: ShadingType.CLEAR, fill: MARKIRO_COLORS.paper } } : {}),
      children: [
        new Paragraph({
          spacing: { before: 0, after: 0, line: 240 },
          children: [new TextRun({ text, size: 18, bold: header })],
        }),
      ],
    });

  const children: FileChild[] = [
    new Table({
      width: { size: contentWidth, type: WidthType.DXA },
      columnWidths: [...widths],
      layout: TableLayoutType.FIXED,
      borders: {
        top: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
        bottom: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
        left: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
        right: { style: BorderStyle.SINGLE, size: 4, color: MARKIRO_COLORS.line },
        insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: MARKIRO_COLORS.line },
        insideVertical: { style: BorderStyle.SINGLE, size: 2, color: MARKIRO_COLORS.line },
      },
      rows: [
        new TableRow({
          tableHeader: true,
          cantSplit: true,
          children: block.columns.map((column, index) =>
            cell(column, widths[index] as number, true),
          ),
        }),
        ...block.rows.map(
          (row) =>
            new TableRow({
              cantSplit: true,
              children: row.map((value, index) => cell(value, widths[index] as number, false)),
            }),
        ),
      ],
    }),
  ];

  if (block.caption) {
    children.push(
      new Paragraph({
        style: "DocumentSummary",
        spacing: { before: 80, after: 120 },
        ...keepNextOn(keepNext),
        children: [new TextRun(block.caption)],
      }),
    );
  } else {
    // Word merges tables that touch, so a form of stacked tables needs a spacer.
    children.push(
      new Paragraph({
        spacing: { before: 0, after: 120 },
        ...keepNextOn(keepNext),
        children: [],
      }),
    );
  }
  return children;
}

function renderStep(
  block: Extract<LegalBlock, { kind: "step" }>,
  stepNumber: number,
  locale: LegalLocale,
  assets: LegalDocxAssets,
): readonly FileChild[] {
  const children: FileChild[] = [
    new Paragraph({
      spacing: { before: 160, after: 60 },
      keepNext: true,
      children: [
        new TextRun({ text: `${copy[locale].step} ${stepNumber}. ${block.title}`, bold: true }),
      ],
    }),
    new Paragraph({ children: [new TextRun(block.text)] }),
  ];

  if (block.image) {
    const data = assets.images?.get(block.image.id);
    if (!data) {
      throw new Error(`Missing instruction image: ${block.image.id}`);
    }
    const { width, height } = readPngDimensions(data, block.image.id);
    const portrait = height > width;
    const displayWidth = portrait
      ? Math.max(1, Math.round((width / height) * INSTRUCTION_PORTRAIT_HEIGHT))
      : INSTRUCTION_IMAGE_WIDTH;
    const displayHeight = portrait
      ? INSTRUCTION_PORTRAIT_HEIGHT
      : Math.max(1, Math.round((height / width) * INSTRUCTION_IMAGE_WIDTH));
    children.push(
      new Paragraph({
        keepNext: true,
        spacing: { before: 60, after: 40 },
        children: [
          new ImageRun({
            type: "png",
            data,
            transformation: { width: displayWidth, height: displayHeight },
            altText: {
              name: block.image.id,
              description: block.image.caption,
              title: block.image.caption,
            },
          }),
        ],
      }),
      new Paragraph({
        style: "DocumentSummary",
        spacing: { after: 120 },
        children: [new TextRun(block.image.caption)],
      }),
    );
  }

  if (block.expected) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: `${copy[locale].expected}: `, bold: true }),
          new TextRun(block.expected),
        ],
      }),
    );
  }
  return children;
}

function readPngDimensions(
  data: Uint8Array,
  imageId: string,
): { readonly width: number; readonly height: number } {
  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length < 24 || PNG_SIGNATURE.some((byte, index) => data[index] !== byte)) {
    throw new Error(`Instruction image is not a PNG: ${imageId}`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width <= 0 || height <= 0) {
    throw new Error(`Instruction image has invalid dimensions: ${imageId}`);
  }
  return { width, height };
}

function normalizeDocx(bytes: Uint8Array, effectiveDate: string): Uint8Array {
  const entries = unzipSync(bytes);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  for (const [name, value] of Object.entries(entries)) {
    if (!/^word\/(?:header|footer)\d+\.xml$/.test(name)) continue;
    entries[name] = encoder.encode(addNoWrapToIdentityCell(decoder.decode(value), name));
  }
  const core = entries["docProps/core.xml"];
  if (!core) throw new Error("Generated DOCX is missing core properties");
  const timestamp = `${effectiveDate}T00:00:00Z`;
  const coreXml = normalizeCorePropertyTimestamps(decoder.decode(core), timestamp);
  entries["docProps/core.xml"] = encoder.encode(coreXml);

  const sortedEntries = Object.fromEntries(
    Object.keys(entries)
      .sort()
      .map((name) => [name, entries[name] as Uint8Array]),
  );
  const normalized = zipSync(sortedEntries, { level: 9 });
  normalizeZipDates(normalized, effectiveDate);
  return normalized;
}

function addNoWrapToIdentityCell(xml: string, partName: string): string {
  const cellTag = "<w:tc>";
  const firstCellStart = xml.indexOf(cellTag);
  const identityCellStart = xml.indexOf(cellTag, firstCellStart + cellTag.length);
  const thirdCellStart = xml.indexOf(cellTag, identityCellStart + cellTag.length);
  if (firstCellStart < 0 || identityCellStart < 0 || thirdCellStart >= 0) {
    throw new Error(`Generated ${partName} must contain exactly two table cells`);
  }

  const identityCellEnd = xml.indexOf("</w:tc>", identityCellStart + cellTag.length);
  const propertiesStart = xml.indexOf("<w:tcPr>", identityCellStart + cellTag.length);
  const propertiesEnd = xml.indexOf("</w:tcPr>", propertiesStart + "<w:tcPr>".length);
  if (
    identityCellEnd < 0 ||
    propertiesStart < 0 ||
    propertiesEnd < 0 ||
    propertiesStart > identityCellEnd ||
    propertiesEnd > identityCellEnd
  ) {
    throw new Error(`Generated ${partName} identity cell has malformed properties`);
  }

  const propertiesXml = xml.slice(propertiesStart, propertiesEnd);
  if (propertiesXml.includes("<w:noWrap")) {
    throw new Error(`Generated ${partName} identity cell already has no-wrap properties`);
  }
  const marginsStart = xml.indexOf("<w:tcMar>", propertiesStart + "<w:tcPr>".length);
  if (marginsStart < 0 || marginsStart > propertiesEnd) {
    throw new Error(`Generated ${partName} identity cell is missing explicit margins`);
  }

  return `${xml.slice(0, marginsStart)}<w:noWrap/>${xml.slice(marginsStart)}`;
}

function isXmlWhitespace(value: string | undefined): boolean {
  return value === " " || value === "\t" || value === "\n" || value === "\r";
}

function findXmlTagEnd(xml: string, start: number, qualifiedName: string): number {
  let quote: '"' | "'" | undefined;
  for (let index = start; index < xml.length; index += 1) {
    const character = xml[index];
    if (quote) {
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === ">") return index;
    if (character === "<") {
      throw new Error(`Generated DOCX has malformed ${qualifiedName} XML element`);
    }
  }
  throw new Error(`Generated DOCX has unterminated ${qualifiedName} XML element`);
}

function replaceXmlElementText(xml: string, qualifiedName: string, value: string): string {
  const openingPrefix = `<${qualifiedName}`;
  let openingStart = -1;
  let searchFrom = 0;
  while (searchFrom < xml.length) {
    const candidate = xml.indexOf(openingPrefix, searchFrom);
    if (candidate < 0) break;
    const delimiter = xml[candidate + openingPrefix.length];
    if (delimiter === ">" || isXmlWhitespace(delimiter)) {
      if (openingStart >= 0) {
        throw new Error(`Generated DOCX has duplicate ${qualifiedName} XML element`);
      }
      openingStart = candidate;
    }
    searchFrom = candidate + openingPrefix.length;
  }
  if (openingStart < 0) {
    throw new Error(`Generated DOCX is missing ${qualifiedName} XML element`);
  }

  const openingEnd = findXmlTagEnd(xml, openingStart + openingPrefix.length, qualifiedName);
  if (xml[openingEnd - 1] === "/") {
    throw new Error(`Generated DOCX has empty ${qualifiedName} XML element`);
  }
  const closingTag = `</${qualifiedName}>`;
  const closingStart = xml.indexOf(closingTag, openingEnd + 1);
  if (closingStart < 0) {
    throw new Error(`Generated DOCX is missing closing ${qualifiedName} XML element`);
  }
  if (xml.slice(openingEnd + 1, closingStart).includes("<")) {
    throw new Error(`Generated DOCX has nested XML element inside ${qualifiedName}`);
  }

  return `${xml.slice(0, openingEnd + 1)}${value}${xml.slice(closingStart)}`;
}

export function normalizeCorePropertyTimestamps(xml: string, timestamp: string): string {
  return replaceXmlElementText(
    replaceXmlElementText(xml, "dcterms:created", timestamp),
    "dcterms:modified",
    timestamp,
  );
}

export function normalizeZipDates(bytes: Uint8Array, effectiveDate: string): void {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(effectiveDate);
  const year = Number(dateMatch?.[1]);
  const month = Number(dateMatch?.[2]);
  const day = Number(dateMatch?.[3]);
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1980 ||
    year > 2107 ||
    parsedDate.getUTCFullYear() !== year ||
    parsedDate.getUTCMonth() + 1 !== month ||
    parsedDate.getUTCDate() !== day
  ) {
    throw new Error(`Legal artifact effective date is not representable in ZIP: ${effectiveDate}`);
  }
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const directory = findEndOfCentralDirectory(view, bytes.byteLength);
  const centralEnd = directory.centralOffset + directory.centralSize;
  const timestampOffsets: { readonly central: number; readonly local: number }[] = [];
  let centralCursor = directory.centralOffset;

  for (let index = 0; index < directory.entryCount; index += 1) {
    assertZipRange(centralCursor, 46, centralEnd, "central directory record");
    if (view.getUint32(centralCursor, true) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory signature at entry ${index}`);
    }

    const compressedSize = view.getUint32(centralCursor + 20, true);
    const uncompressedSize = view.getUint32(centralCursor + 24, true);
    const nameLength = view.getUint16(centralCursor + 28, true);
    const extraLength = view.getUint16(centralCursor + 30, true);
    const commentLength = view.getUint16(centralCursor + 32, true);
    const diskStart = view.getUint16(centralCursor + 34, true);
    const localOffset = view.getUint32(centralCursor + 42, true);
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff ||
      diskStart !== 0
    ) {
      throw new Error("ZIP64 and multi-disk legal artifacts are not supported");
    }

    const centralNameStart = centralCursor + 46;
    const centralRecordLength = 46 + nameLength + extraLength + commentLength;
    assertZipRange(centralCursor, centralRecordLength, centralEnd, "central directory entry");
    assertZipRange(localOffset, 30, directory.centralOffset, "referenced local header");
    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header signature for central entry ${index}`);
    }

    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const localNameStart = localOffset + 30;
    const localDataStart = localNameStart + localNameLength + localExtraLength;
    assertZipRange(
      localOffset,
      30 + localNameLength + localExtraLength + compressedSize,
      directory.centralOffset,
      "local file entry",
    );
    if (
      nameLength !== localNameLength ||
      !equalBytes(
        bytes.subarray(centralNameStart, centralNameStart + nameLength),
        bytes.subarray(localNameStart, localNameStart + localNameLength),
      )
    ) {
      throw new Error(`ZIP local and central names differ at entry ${index}`);
    }
    if (localDataStart + compressedSize > directory.centralOffset) {
      throw new Error(`ZIP local payload exceeds the central directory at entry ${index}`);
    }

    timestampOffsets.push({ central: centralCursor, local: localOffset });
    centralCursor += centralRecordLength;
  }

  if (centralCursor !== centralEnd) {
    throw new Error("ZIP central directory size does not match its declared entries");
  }
  for (const offsets of timestampOffsets) {
    view.setUint16(offsets.central + 12, 0, true);
    view.setUint16(offsets.central + 14, dosDate, true);
    view.setUint16(offsets.local + 10, 0, true);
    view.setUint16(offsets.local + 12, dosDate, true);
  }
}

function findEndOfCentralDirectory(
  view: DataView,
  byteLength: number,
): {
  readonly centralOffset: number;
  readonly centralSize: number;
  readonly entryCount: number;
} {
  if (byteLength < 22) throw new Error("Generated DOCX is too short to be a ZIP archive");
  const lowerBound = Math.max(0, byteLength - 65_557);
  for (let offset = byteLength - 22; offset >= lowerBound; offset -= 1) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength !== byteLength) continue;

    const diskNumber = view.getUint16(offset + 4, true);
    const centralDisk = view.getUint16(offset + 6, true);
    const diskEntries = view.getUint16(offset + 8, true);
    const entryCount = view.getUint16(offset + 10, true);
    const centralSize = view.getUint32(offset + 12, true);
    const centralOffset = view.getUint32(offset + 16, true);
    if (
      diskNumber !== 0 ||
      centralDisk !== 0 ||
      diskEntries !== entryCount ||
      entryCount === 0xffff ||
      centralSize === 0xffffffff ||
      centralOffset === 0xffffffff ||
      centralOffset + centralSize !== offset ||
      entryCount * 46 > centralSize
    ) {
      continue;
    }
    return { centralOffset, centralSize, entryCount };
  }
  throw new Error("Generated DOCX has no valid single-disk ZIP central directory");
}

function assertZipRange(offset: number, length: number, limit: number, label: string): void {
  if (offset < 0 || length < 0 || offset > limit || length > limit - offset) {
    throw new Error(`Generated DOCX has an out-of-bounds ${label}`);
  }
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}
