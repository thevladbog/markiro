export { gs1CheckDigit, hasValidCheckDigit } from "./gs1/check-digit.js";
export { DomainError } from "./errors.js";
export {
  commercialTaxDefaults,
  explicitCommercialPeriodTerm,
  isCommercialTaxAllowed,
  resolveCommercialPeriod,
  resolveExplicitCommercialPeriod,
} from "./commercial-terms.js";
export type {
  CommercialBillingPeriod,
  CommercialPeriod,
  CommercialTax,
  SellerTaxPolicy,
} from "./commercial-terms.js";
export * from "./product-attributes/index.js";
export { gtinMatchesPrefix, isValidGtin, normalizeToGtin14 } from "./gs1/gtin.js";
export { parseImportGtins } from "./catalog/national-catalog.js";
export { canonicalizeKm, kmHash, kmKey, MAX_KM_UTF8_BYTES, parseKm } from "./gs1/km.js";
export type { ParsedKm } from "./gs1/km.js";
export * from "./product-labels/contracts.js";
export { buildProductLabelFixtures } from "./product-labels/fixtures.js";
export * from "./product-labels/history.js";
export * from "./product-labels/km.js";
export * from "./product-labels/state.js";
export { rasterizeGs1DataMatrix } from "./barcodes/gs1-data-matrix.js";
export {
  assertDuplicateTemplate,
  buildDuplicateLabelTemplate,
  buildDuplicateLabelTemplates,
  buildLegacyDuplicateLabelTemplates,
  buildPreviousDuplicateLabelTemplates,
  DUPLICATE_LABEL_TEMPLATE_NAME,
} from "./labels/duplicate.js";
export {
  buildSscc,
  formatSsccHri,
  formatSsccWithAi,
  isValidSscc,
  parseScannedSscc,
  parseSscc,
  ssccSerialCapacity,
} from "./gs1/sscc.js";
export type { ParsedSscc } from "./gs1/sscc.js";
export { classifyScan } from "./scan/classify.js";
export {
  resolveWarehouseReprintScan,
  compareWarehouseReprintLabel,
} from "./warehouse-reprint/scan.js";
export type { WarehouseReprintScan, WarehouseScanRepair } from "./warehouse-reprint/scan.js";
export * from "./warehouse-reprint/contracts.js";
export { applyWarehouseReprintEvent } from "./warehouse-reprint/state.js";
export {
  buildWarehouseCodeOnlyBoxTemplate,
  buildWarehouseCodeOnlyLabelTemplate,
} from "./warehouse-reprint/template.js";
export type {
  WarehouseReprintState,
  WarehouseReprintProjection,
} from "./warehouse-reprint/state.js";
export {
  warehouseBoxSource,
  warehouseBoxTemplate,
  warehousePreparedEvent,
} from "./warehouse-reprint/fixtures.js";
export type { ScanInput } from "./scan/classify.js";
export { validatePickupKm } from "./scan/pickup.js";
export type { PickupKmResult } from "./scan/pickup.js";
export { validateShiftScan } from "./scan/validate.js";
export { boxMembershipDigestV1 } from "./sync/box-reconciliation.js";
export type { ScanVerdict, ShiftScanContext } from "./scan/validate.js";
export {
  cloudLabelTemplateSpecSchema,
  cloudLabelTemplateSpecStrictSchema,
  LABEL_FIELDS,
  LABEL_TEXT_FIELDS,
  LOT_NUMBER_LABEL_FIELD,
  labelElementVisible,
  labelFieldDataSchema,
  labelFieldDisplayValue,
  labelTemplateSpecSchema,
  labelTemplateSpecStrictSchema,
  mmToDots,
  parseLabelTemplate,
  ptToDots,
  QTY_UNIT_SUFFIX,
  sampleLabelData,
  withPrinterDpi,
} from "./labels/model.js";
export { lotNumberLabelWidthDots, rasterizeLabelLotNumber } from "./labels/lot-number-raster.js";
export {
  isBoxLabelTemplateEligible,
  isPalletLabelTemplateEligible,
  labelTemplateUsesField,
  resolveBoxLabelTemplateDefault,
} from "./labels/eligibility.js";
export type {
  BoxLabelTemplateDefault,
  BoxLabelTemplateDefaultSource,
  BoxLabelTemplateEligibility,
} from "./labels/eligibility.js";
export { formatLabelDate, LABEL_DATE_FORMAT } from "./labels/date.js";
export { addCalendarDays, shelfLifeExpiryDate } from "./labels/shelf-life.js";
export {
  boxLabelFields,
  effectiveProductionIsoDate,
  expiryIsoDate,
  localIsoDate,
} from "./labels/box-label.js";
export type { BoxLabelInput } from "./labels/box-label.js";
export { palletLabelFields } from "./labels/pallet-label.js";
export type { PalletLabelInput } from "./labels/pallet-label.js";
export {
  code128ModuleCount,
  CODE128_FNC1_MODULES,
  CODE128_FRAME_MODULES,
  CODE128_SYMBOL_MODULES,
  EAN13_MODULES,
  GS1_128_QUIET_ZONE_MODULES,
} from "./labels/code128.js";
export {
  DEFAULT_BOX_LABEL_TEMPLATE_NAME,
  SSCC_BARCODE_MODULES,
  ssccModuleWidthMm,
  buildDateFreeBoxLabelTemplates,
  buildDatedBoxLabelTemplates,
  buildDefaultLabelTemplates,
  buildLegacyDateFreeBoxLabelTemplates,
  buildLegacyDatedBoxLabelTemplates,
  buildLegacyPrintNameBoxLabelTemplates,
  buildPrintNameBoxLabelTemplates,
} from "./labels/defaults.js";
export type { DefaultLabelTemplate, LegacyStockLabelTemplate } from "./labels/defaults.js";
export {
  buildPalletLabelTemplates,
  PALLET_LABEL_58X40_TEMPLATE_NAME,
  PALLET_LABEL_TEMPLATE_NAME,
} from "./labels/pallet-defaults.js";
export {
  buildAutonomStockLabelTemplates,
  buildStockLotNumberLabelVariants,
} from "./labels/stock-lot-number.js";
export type { StockLotNumberLabelVariant } from "./labels/stock-lot-number.js";
export { withAutonomPrinterDpi } from "./labels/autonom-thermal-75x120.js";
export type {
  LabelBarcodeElement,
  LabelBoxElement,
  LabelElement,
  LabelField,
  LabelFieldData,
  LabelFieldElement,
  LabelLineElement,
  LabelTemplateSpec,
  LabelTextElement,
  LabelTextField,
  PrinterDpi,
} from "./labels/model.js";
export {
  MAX_LABEL_CODE_BYTES,
  MAX_LABEL_CODE_COMMANDS,
  MAX_LABEL_CODE_ELEMENTS,
  parseLabelCode,
} from "./labels/import.js";
export type {
  LabelCodeLanguage,
  LabelImportFormat,
  LabelImportResult,
  LabelImportWarning,
  LabelImportWarningCode,
  ParseLabelCodeOptions,
} from "./labels/import.js";
export { parseZplLabel } from "./labels/zpl-import.js";
export { parseTsplLabel } from "./labels/tspl-import.js";
export { parseLabelJson } from "./labels/json-import.js";
export type { LabelJsonImportResult, ParseLabelJsonOptions } from "./labels/json-import.js";
export {
  buildGfaCommand,
  generateZpl,
  needsImageRendering,
  rasterAlignOffsetDots,
} from "./labels/zpl.js";
export type { GenerateZplDeps, RasterResult, RasterizeTextFn } from "./labels/zpl.js";
export type { RasterizeTextOptions } from "./labels/raster-types.js";
export {
  AVG_CHAR_WIDTH_EM,
  clipWithEllipsis,
  estimatedLineCount,
  estimatedTextWidthMm,
  LINE_HEIGHT_EM,
  ptToMm,
  wrapTextToWidth,
  WRAP_ELLIPSIS,
} from "./labels/wrap.js";
export {
  BAR_WIDTH_PER_CHAR_FACTOR,
  elementBoundsMm,
  INTERIOR_MODULES,
  QUIET_ZONE_MODULES,
  TOTAL_MODULES,
} from "./labels/bounds.js";
export type { BoundsMm } from "./labels/bounds.js";
export { buildBitmapCommand, generateTspl } from "./labels/tspl.js";
export type { GenerateTsplDeps } from "./labels/tspl.js";
export { bitmapToTsplBytes, bitmapToZplHex, convertToMonochrome } from "./labels/raster.js";
export type { TsplBytesPacking, ZplHexPacking } from "./labels/raster.js";
export {
  renderCode128Svg,
  renderDataMatrixSvg,
  renderLiteralDataMatrixSvg,
  renderQrSvg,
} from "./barcodes/svg.js";
export {
  formatShiftTaskBarcode,
  parseShiftTaskBarcode,
  SHIFT_TASK_BARCODE_PREFIX,
} from "./barcodes/task-tokens.js";
export {
  deriveDigestB64,
  formatPhc,
  isCanonicalDigestB64,
  parsePhc,
  PHC_ITERATIONS,
  verifyPhc,
} from "./crypto/phc.js";
export type { ParsedPhc } from "./crypto/phc.js";
export {
  MAX_BOX_CLOSURES_PER_SYNC_BATCH,
  MAX_PALLET_CLOSURES_PER_SYNC_BATCH,
  MAX_PALLET_MEMBERSHIPS_PER_SYNC_BATCH,
  MAX_SYNC_BATCH_ID_CHARS,
} from "./sync/limits.js";
export {
  isShiftCloseReasonCode,
  SHIFT_CLOSE_REASON_CODES,
  shiftCloseReasonRequired,
} from "./shift-close.js";
export type { ShiftCloseReasonCode } from "./shift-close.js";
export { formatShiftNumber, shiftMonthKey } from "./shift-number.js";
export {
  canDisposeChzCode,
  chzFilteredCisReportPolicy,
  classifyInventorySnapshotRow,
  INVENTORY_CHZ_STATUSES,
} from "./inventory/index.js";
export {
  createInventoryDocumentRegistry,
  getInventoryDocumentFormat,
  getRegisteredInventoryDocumentFormat,
  INVENTORY_DOCUMENT_FORMAT_AVAILABILITIES,
  INVENTORY_DOCUMENT_FORMATS,
  INVENTORY_DOCUMENT_MIME_TYPE_PATTERN,
  INVENTORY_DOCUMENT_SOURCE_CATEGORIES,
  inventoryDocumentFormatDescriptorSchema,
  inventoryDocumentRegistry,
  InventoryDocumentRegistryError,
} from "./inventory/index.js";
export type {
  InventoryDocumentFormatAvailability,
  InventoryDocumentFormatDescriptor,
  InventoryDocumentRegistry,
  InventoryDocumentRegistryErrorCode,
  InventoryDocumentSourceCategory,
} from "./inventory/index.js";
export {
  generateInventoryAggregationXml,
  generateInventoryAggregationXmlV2,
  generateInventoryBalancesByProductionDateCsv,
  generateInventoryCurrentStockCsv,
  generateInventoryCurrentStockCsvV1,
  generateInventoryCurrentStockTxt,
  generateInventoryDisaggregationXml,
  generateInventoryFinalBoxContentsCsv,
  generateInventoryFinalBoxesTxt,
  generateInventoryWriteOffCsv,
  generateInventoryWriteOffTxt,
  inventoryDocumentFilenamePrefix,
  InventoryDocumentGenerationError,
  isParticipantInn,
} from "./inventory/index.js";
export {
  GismtDisaggregationError,
  renderGismtDisaggregationJson,
  renderGismtDisaggregationXml,
} from "./gismt-disaggregation.js";
export type {
  GismtDisaggregationErrorCode,
  GismtDisaggregationInput,
  RenderedGismtDisaggregation,
} from "./gismt-disaggregation.js";
export type {
  InventoryDocumentGeneratedPart,
  InventoryDocumentGenerationErrorCode,
  InventoryDocumentGenerationMetadata,
  InventoryDocumentGenerationSource,
} from "./inventory/index.js";
export { selectEligibleInventoryFinalBoxes } from "./inventory/index.js";
export type { EligibleInventoryFinalBox } from "./inventory/index.js";
export {
  INVENTORY_EVENT_BATCH_SIZE,
  INVENTORY_EVENT_BATCH_CLAIM_OUTCOME_SIZE,
  INVENTORY_EVENT_CLAIM_OUTCOME_SIZE,
  INVENTORY_EVENT_OUTCOMES,
  INVENTORY_EVENT_REASON_CODES,
  INVENTORY_PROGRESS_CURSOR_PATTERN,
  INVENTORY_PROGRESS_PAGE_SIZE,
  inventoryEventBatchDigest,
  inventoryEventBatchPayloadSchema,
  inventoryEventBatchResponseSchema,
  inventoryEventBatchSchema,
  inventoryEventOutcomeSchema,
  inventoryRepackMutationSchema,
  inventoryEventClaimOutcomeSchema,
  inventoryEventSchema,
  inventoryProgressChangeSchema,
  inventoryProgressCursorSchema,
  inventoryProgressPageSchema,
  parseInventoryEventBatch,
  parseInventoryEventBatchResponse,
  parseInventoryProgressPage,
} from "./inventory/index.js";
export type {
  InventoryClaimWinner,
  InventoryEvent,
  InventoryEventBatch,
  InventoryEventBatchPayload,
  InventoryEventBatchResponse,
  InventoryEventClaimOutcome,
  InventoryEventOutcome,
  ExpectedInventoryProgressPage,
  InventoryProgressChange,
  InventoryProgressPage,
  InventoryRepackMutation,
} from "./inventory/index.js";
export {
  inventorySnapshotContentDigest,
  inventorySnapshotPageDigest,
  parseStationInventoryBundleManifest,
  parseStationInventoryBundlePage,
  STATION_INVENTORY_BUNDLE_LIMITS,
  stationInventoryBundleCodeSchema,
  stationInventoryBundleManifestSchema,
  stationInventoryBundlePageSchema,
} from "./inventory/index.js";
export type {
  StationInventoryBundleCode,
  StationInventoryBundleManifest,
  StationInventoryBundlePage,
} from "./inventory/index.js";
export type {
  InventoryChzCodeDispositionInput,
  InventoryChzStatus,
  InventoryCodeState,
  InventoryProductionDateRange,
  InventorySnapshotClassification,
  InventorySnapshotSourceRow,
} from "./inventory/index.js";
export { classifyInventoryScan, resolveInventoryScanSourceDate } from "./inventory/index.js";
export { createInventoryRepackingState, reduceInventoryRepacking } from "./inventory/index.js";
export type {
  InventoryRepackBoxState,
  InventoryRepackMembership,
  InventoryRepackObservationClassification,
  InventoryRepackingAction,
  InventoryRepackingEffect,
  InventoryRepackingFailureReason,
  InventoryRepackingPhase,
  InventoryRepackingResult,
  InventoryRepackingState,
} from "./inventory/index.js";
export type {
  InventoryBoxChildClassification,
  InventoryLocalClaim,
  InventoryOriginClassification,
  InventoryScanClassification,
  InventoryScanClassifierContext,
  InventoryScanSnapshotRow,
  InventoryScanSourceDate,
} from "./inventory/index.js";
export {
  CABINET_CAPABILITY,
  hasCabinetCapabilities,
  resolveCabinetAccess,
} from "./access/cabinet.js";
export type { CabinetCapability, CabinetRole, ResolvedCabinetAccess } from "./access/cabinet.js";
export {
  getShiftExportFormat,
  renderShiftExport,
  sanitizeShiftExportFilenameSegment,
  SHIFT_EXPORT_FORMATS,
  ShiftExportDomainError,
  shiftExportFormatRequiresPallets,
  shiftExportSourceModeFor,
} from "./shift-exports.js";
export type {
  RenderShiftExportInput,
  ShiftExportBoxMode,
  ShiftExportDocumentMetadata,
  ShiftExportDomainErrorCode,
  ShiftExportFormatDescriptor,
  ShiftExportFormatId,
  ShiftExportPalletGroup,
  ShiftExportPart,
  ShiftExportSource,
} from "./shift-exports.js";
export {
  getPalletExportFormat,
  PALLET_EXPORT_FORMATS,
  renderPalletAggregationExport,
} from "./pallet-exports.js";
export type {
  PalletExportFormatDescriptor,
  PalletExportFormatId,
  RenderPalletAggregationExportInput,
} from "./pallet-exports.js";

export * from "./validation-reprocessing.js";
export * from "./offline-grants/types.js";
export * from "./offline-grants/contracts.js";
export * from "./offline-grants/jws.js";
export * from "./offline-grants/clock.js";
export * from "./offline-grants/decision.js";
export * from "./offline-grants/budgets.js";

export type { ReportCode, ReportOrg } from "./print-forms/contents-report.js";
export { renderBoxReportHtml } from "./print-forms/box-report.js";
export type { BoxReportCode, BoxReportData } from "./print-forms/box-report.js";
export { renderSetReportHtml } from "./print-forms/set-report.js";
export type { SetReportCode, SetReportData } from "./print-forms/set-report.js";
export { renderPalletReportHtml } from "./print-forms/pallet-report.js";
export type { PalletReportBox, PalletReportData } from "./print-forms/pallet-report.js";
export {
  renderPalletPlacardHtml,
  renderShiftPlacardsHtml,
  summarizeByProductionDate,
} from "./print-forms/pallet-placard.js";
export type {
  PalletPlacardBox,
  PalletPlacardData,
  PlacardDateRow,
  PlacardFormat,
} from "./print-forms/pallet-placard.js";
export { renderPairingCardFragment, renderPairingCardHtml } from "./print-forms/pairing-card.js";
export type { PairingCardData, PairingCardFormat } from "./print-forms/pairing-card.js";
export { renderShiftTaskFormHtml } from "./print-forms/shift-task-form.js";
export type { ShiftTaskFormData } from "./print-forms/shift-task-form.js";
// The chrome helpers stay grouped under one name: `escapeHtml`, `formatInteger`
// and friends are generic names that should not crowd the package root, and
// contents-report.ts has a different `escapeHtml` of its own.
export * as taskFormChrome from "./print-forms/task-form-chrome.js";
export {
  DISAGGREGATION_MANUAL_UPLOAD_NOTE,
  renderDisaggregationReportHtml,
} from "./print-forms/disaggregation-report.js";
export type {
  DisaggregationReportBox,
  DisaggregationReportCode,
  DisaggregationReportData,
  DisaggregationReportLine,
} from "./print-forms/disaggregation-report.js";

export {
  createLabelRenderPlan,
  emitLabelRenderPlan,
  labelRasterSvgPath,
} from "./labels/render-plan.js";
export type { LabelRenderPlan, LabelRenderElement } from "./labels/render-plan.js";

export {
  encodeMonoRaster,
  decodeMonoRaster,
  rotateMonoRasterClockwise,
  MONO_RASTER_MAX_BYTES,
  MONO_RASTER_HEADER_BYTES,
} from "./labels/mono-raster.js";
export type { MonoRaster, MonoRasterBounds } from "./labels/mono-raster.js";

export { productLabelPrintFormat, productLabelPrintIdentity } from "./product-labels/contracts.js";
export type { ProductLabelPrintIdentity } from "./product-labels/contracts.js";
export { renderMonoLabel } from "./labels/mono-render.js";

export {
  palletSheetSpecSchema,
  palletSheetUsesLotNumber,
  sheetNodeSchema,
  parsePalletSheetSpec,
  ssccWidthMm,
  PALLET_SHEET_FIELDS,
  PALLET_SHEET_DPI,
  PALLET_SHEET_MAX_NODES,
  PALLET_SHEET_MAX_DEPTH,
  GS1_128_MAX_WIDTH_MM,
  GS1_128_QUIET_MODULES,
  SSCC_SYMBOL_MODULES,
} from "./labels/pallet-sheet-model.js";
export type {
  PalletSheetSpecV2,
  PalletSheetField,
  SheetNode,
  SheetFlowNode,
  SheetCanvasNode,
  SheetTextNode,
  SheetFieldNode,
  SheetFieldRowNode,
  SheetLogoNode,
  SheetLineNode,
  SheetBoxNode,
  SheetSpacerNode,
  SheetMargins,
  SheetSsccFooter,
} from "./labels/pallet-sheet-model.js";
export {
  parseStoredLabelTemplate,
  parseStoredLabelJson,
  serializeStoredLabelJson,
  isPalletSheetSpec,
} from "./labels/stored-template.js";
export type {
  StoredLabelTemplateSpec,
  StoredTemplateJson,
  StoredLabelJsonOptions,
} from "./labels/stored-template.js";

export { wrapTextToWidthStrict } from "./labels/wrap.js";
export {
  buildPalletSheetLotNumberPresets,
  buildPalletSheetPresets,
} from "./labels/pallet-sheet-defaults.js";
export type { PalletSheetPreset } from "./labels/pallet-sheet-defaults.js";
export {
  renderPalletSheet,
  nominalSheetGeometry,
  resolvePalletSheetGeometry,
} from "./labels/pallet-sheet-render.js";
export type {
  PalletSheetContext,
  SheetGeometry,
  ResolvedSheetGeometry,
  SheetElementRegion,
  SheetLogo,
} from "./labels/pallet-sheet-render.js";
export type { MonoBitmap } from "./labels/mono-compose.js";
export {
  PALLET_SHEET_PROTOCOL,
  palletSheetTemplateSnapshotSchema,
  createPalletSheetSnapshot,
  parsePalletSheetSnapshot,
} from "./labels/pallet-sheet-snapshot.js";
export type { PalletSheetTemplateSnapshot } from "./labels/pallet-sheet-snapshot.js";
export {
  organizationBrandingDescriptorSchema,
  organizationLogoDescriptorSchema,
  logoFromRgba,
} from "./labels/pallet-sheet-branding.js";
export type { OrganizationBrandingDescriptor } from "./labels/pallet-sheet-branding.js";
export { validateMonoBitmap } from "./labels/mono-compose.js";
export { sheetLogoFingerprint } from "./labels/pallet-sheet-branding.js";

export {
  projectThermalLabelForClient,
  THERMAL_LABEL_BRANDING_PROTOCOL,
} from "./labels/thermal-compatibility.js";
export { renderLabelLogo } from "./labels/label-logo.js";

export {
  PALLET_SHEET_FOOTER_CAPABILITY,
  palletSheetRequiresFooterCapability,
} from "./labels/pallet-sheet-model.js";

export * from "./warehouse-reprint/label-facts.js";

export * from "./warehouse-reprint/pallet-contracts.js";

export * from "./warehouse-reprint/pallet-branding.js";

export * from "./warehouse-reprint/pallet-reprint-v2.js";

export * from "./warehouse-reprint/pallet-data.js";

export * from "./warehouse-reprint/unified-contracts.js";

export { isValidInn, normalizeInn } from "./inn.js";
export * from "./signed-documents/compact-jws.js";
export { utf16BoundedString } from "./utf16-string.js";
export * from "./standalone-license/index.js";

export {
  applyPrinterOutputMode,
  PRINTER_OUTPUT_MODES,
  type PrinterOutputMode,
} from "./labels/printer-output-mode.js";
export {
  STANDALONE_LEGACY_UNF_FORMATS,
  STANDALONE_SHIFT_EXPORT_FORMATS,
  STANDALONE_SET_EXPORT_FORMATS,
  getStandaloneExportFormat,
  renderStandaloneUnfExport,
  renderStandaloneSetExport,
} from "./standalone-exports.js";
export type {
  StandaloneShiftExportFormat,
  StandaloneSetExportFormat,
  StandaloneExportPart,
  StandaloneUnfSource,
  StandaloneExportSet,
} from "./standalone-exports.js";

export { buildGismtTransportAggregation } from "./gismt-aggregation.js";
export { buildMarkingLabel20 } from "./labels/marking.js";

export {
  rollFile,
  rollPositions,
  rollPages,
  type RollItem,
  type RollPosition,
} from "./sscc-roll.js";
