import type { LegalDocumentSource } from "../types.js";

export const STANDALONE_SSCC_POOLS_CONTENT = {
  ru: {
    locale: "ru",
    title: "Пулы SSCC и печать этикеток до смены",
    summary:
      "Подготовьте в Маркиро Автоном рулон для коробов и палет, проверьте данные смены на этикетках и передайте рулон на линию.",
    sections: [
      {
        id: "source",
        heading: "1. Выберите источник SSCC",
        blocks: [
          {
            kind: "paragraph",
            text: "SSCC — уникальный номер короба или палеты. Пул — запас таких номеров. Вы можете заранее напечатать этикетки и наклеить их на упаковки. Состав каждой упаковки Автоном запишет при сканировании на линии.",
          },
          {
            kind: "step",
            title: "Для этикеток с данными товара выберите «Пул смены»",
            text: "В офисе откройте «Производство» → «Смены» → «Запланировать смену». Выберите агрегацию, товар и линию. Проверьте дату производства, партию, вместимость короба и шаблон. Если собираете палеты, включите их и укажите количество коробов на палете и шаблон палеты. В поле «Источник SSCC» выберите «Пул смены».",
          },
          {
            kind: "step",
            title: "Укажите порядок сканирования",
            text: "В поле «Порядок смены» выберите последовательность действий оператора. Например, «Палета → Короб → Коды», если этикетки уже наклеены. Без палет доступны «Короб → Коды» и «Коды → Короб». Сохраните смену. Порядок будет одинаковым на всех устройствах.",
          },
          {
            kind: "callout",
            tone: "info",
            text: "Если рулон нужен для нескольких смен, выберите «Общие пулы». Создайте запас в разделе «Производство» → «Смены» → «Пулы SSCC» → «Создать общий пул». Укажите владельца SSCC. Даже если открыть общий пул из смены, на этикетках не будет данных этой смены и товара.",
          },
        ],
      },
      {
        id: "issue",
        heading: "2. Выпустите номера для рулона",
        blocks: [
          {
            kind: "step",
            title: "Откройте сохранённую смену",
            text: "На вкладке «Этикетки SSCC» нажмите «Создать пул смены». Проверьте владельца, префикс GS1 и цифры расширения для коробов и палет. Если нужны только короба, выберите «Только короба» и укажите их количество. Для отдельных этикеток палет выберите «Только палеты».",
          },
          {
            kind: "step",
            title: "Для печати комплектами выберите «По палетам»",
            text: "Укажите число палет и копий этикетки на каждую палету. Вместимость берётся из смены. В примере на одну палету приходится 40 коробов. Позиции 1 и 2 — две копии одного SSCC палеты, позиции с 3 по 42 — разные SSCC коробов. Итого 41 номер и 42 этикетки. Для следующей палеты порядок повторится.",
            image: { id: "issue", caption: "Состав рулона для одной палеты с 40 коробами" },
          },
          {
            kind: "step",
            title: "Проверьте количество и диапазоны номеров",
            text: "Нажмите «Проверить выпуск». Чтобы исправить количество, нажмите «К параметрам». Если всё верно, подтвердите выпуск. В нашем примере кнопка называется «Выпустить 41 SSCC».",
          },
          {
            kind: "callout",
            tone: "warning",
            text: "После подтверждения Автоном сразу резервирует номера. Отменить выпуск нельзя. Если нужно заново напечатать этикетки, откройте уже созданный пул.",
          },
        ],
      },
      {
        id: "templates",
        heading: "3. Проверьте оба шаблона",
        blocks: [
          {
            kind: "step",
            title: "Выберите принтер и диапазон",
            text: "В карточке пула нажмите «Печать на принтере». Выберите принтер Windows. Укажите первую и последнюю позиции включительно. Для всего комплекта из примера оставьте диапазон с 1 по 42. Сверьте размер этикеток в принтере с размером обоих шаблонов.",
          },
          {
            kind: "step",
            title: "Сверьте образцы короба и палеты",
            text: "Автоном предложит подходящие шаблоны из смены. В полях «Шаблон короба» и «Шаблон палеты» можно выбрать другие варианты для этой печати. Настройки смены сохранятся. Выберите шаблон с нужными полями. Автоном подставит название товара, GTIN, партию, дату производства, срок годности, номер смены, контрагента и логотип, если эти данные заполнены.",
            image: { id: "templates", caption: "Два шаблона в одном задании на печать" },
          },
          {
            kind: "callout",
            tone: "warning",
            text: "Количество на этикетке рассчитывается по плановой вместимости. При 12 штуках в коробе и 40 коробах на палете получится 480 штук. Если последняя упаковка может быть неполной, выберите для неё шаблон без количества.",
          },
          {
            kind: "paragraph",
            text: "До открытия смены Автоном берёт данные товара из справочника. После открытия он использует сведения, сохранённые при старте. Если до старта меняли товар, дату или партию, сверьте уже напечатанный рулон с карточкой смены.",
          },
        ],
      },
      {
        id: "range",
        heading: "4. Напечатайте комплект или часть рулона",
        blocks: [
          {
            kind: "step",
            title: "Для одного вида упаковки укажите его позиции",
            text: "В нашем примере диапазон с 3 по 42 оставляет только «Шаблон короба». Для двух копий этикетки палеты выберите позиции 1 и 2. Если в пуле изначально только короба или только палеты, сразу появится одно поле выбора шаблона.",
            image: { id: "boxes", caption: "Позиции с 3 по 42 содержат только этикетки коробов" },
          },
          {
            kind: "step",
            title: "Отправьте этикетки на печать",
            text: "Для пробы выберите позиции с 1 по 3 и нажмите «Отправить на печать». Проверьте оба штрихкода рабочим сканером. Если этикетки подходят, отметьте печать по позиции 3 и продолжите с позиции 4. Если один из образцов не проходит проверку, проверьте формат бумаги в драйвере и выберите подходящий шаблон с GS1-128 для SSCC. Оператор и код Data Matrix отдельной единицы товара при предварительной печати ещё неизвестны.",
          },
          {
            kind: "callout",
            tone: "info",
            text: "Если нужен файл, нажмите «Выгрузить этикетки». Для собственных макетов в BarTender используйте CSV или XLSX. Готовый PDF 58 × 40 мм содержит штрихкод и номер SSCC. Выбранные в окне прямой печати шаблоны к этому PDF не применяются.",
          },
        ],
      },
      {
        id: "receipt",
        heading: "5. Сверьте рулон и отметьте печать",
        blocks: [
          {
            kind: "step",
            title: "Проверьте, какие этикетки вышли из принтера",
            text: "Сообщение «В очередь отправлено» показывает, сколько этикеток приняла Windows. Сравните последнюю этикетку на рулоне с таблицей «Порядок печати». Учитывайте каждую копию отдельно. Если результат неясен, проверьте очередь принтера, прежде чем отправлять задание снова.",
            image: { id: "roll", caption: "Две первые позиции в таблице относятся к одной палете" },
          },
          {
            kind: "step",
            title: "Запишите последнюю напечатанную позицию",
            text: "Нажмите «Отметить печать». Если готовы все этикетки с начала рулона по позицию 42, введите 42 и нажмите «Сохранить результат». Если принтер остановился после позиции 17, сохраните 17. Снова откройте «Печать на принтере» и проверьте, что первая позиция — 18.",
            image: { id: "receipt", caption: "Подтверждение всех 42 этикеток готового рулона" },
          },
        ],
      },
      {
        id: "handover",
        heading: "6. Передайте этикетки на линию",
        blocks: [
          {
            kind: "step",
            title: "Раздайте операторам разные отрезки рулона",
            text: "Обе копии этикетки одной палеты приклейте к этой палете. На каждый короб наклейте свою этикетку. Для работы без сети нажмите «Выделить для устройства», выберите устройство и укажите диапазон со всеми копиями каждого номера. До отключения сети дождитесь загрузки запаса на устройство.",
          },
          {
            kind: "step",
            title: "Сканируйте по подсказкам на экране",
            text: "При порядке «Палета → Короб → Коды» отсканируйте SSCC палеты, затем SSCC первого короба и коды товаров в нём. Для следующего короба отсканируйте его этикетку и товары. При закрытии упаковки новая этикетка не печатается.",
          },
          {
            kind: "unordered-list",
            items: [
              "Если этикетка повреждена, найдите её по SSCC в таблице и нажмите «Повторная печать». Уничтожьте повреждённую копию. Повторная печать сохраняет тот же номер.",
              "Если номера закончились, откройте «Этикетки SSCC» в карточке этой смены и нажмите «Выпустить ещё». Номера из общего пула для этой смены не подойдут.",
            ],
          },
          {
            kind: "callout",
            tone: "warning",
            text: "Неиспользованные этикетки пула смены отделите от общих рулонов. После закрытия смены эти номера нельзя использовать в другой смене.",
          },
        ],
      },
    ],
  },
  en: {
    locale: "en",
    title: "Office: printing SSCC labels before a shift",
    summary:
      "This is an informational translation. The Russian edition is authoritative. Prepare a roll of box and pallet labels in Markiro Autonom, check the shift details and hand the roll to the line operator.",
    sections: [
      {
        id: "source",
        heading: "1. Choose the SSCC source",
        blocks: [
          {
            kind: "paragraph",
            text: "An SSCC is a unique number for a box or pallet. A pool is a reserve of these numbers. You can print and apply the labels in advance. Autonom records the contents of each package as the operator scans it on the line. The Russian labels in this guide match the controls on screen.",
          },
          {
            kind: "step",
            title: "Select «Пул смены» (Shift pool) to print product details",
            text: "In the office app, open «Производство» → «Смены» → «Запланировать смену» (Production → Shifts → Plan a shift). Choose aggregation, the product and the line. Check the production date, lot, box capacity and template. If you use pallets, enable them and set the number of boxes per pallet and the pallet template. Under «Источник SSCC» (SSCC source), choose «Пул смены».",
          },
          {
            kind: "step",
            title: "Set the scanning order",
            text: "In «Порядок смены» (Shift order), choose the operator's sequence. For labels already in place, try «Палета → Короб → Коды» (Pallet → Box → Item codes). Without pallets, choose «Короб → Коды» or «Коды → Короб». Save the shift. All devices follow the same order.",
          },
          {
            kind: "callout",
            tone: "info",
            text: "To share a roll across shifts, choose «Общие пулы» (General pools). Open «Производство» → «Смены» → «Пулы SSCC» → «Создать общий пул» and select the SSCC owner. General pool labels omit product and shift details even when you open the pool from a shift.",
          },
        ],
      },
      {
        id: "issue",
        heading: "2. Issue numbers for the roll",
        blocks: [
          {
            kind: "step",
            title: "Open the saved shift",
            text: "On the «Этикетки SSCC» (SSCC labels) tab, click «Создать пул смены» (Create shift pool). Check the owner, GS1 prefix and extension digits for boxes and pallets. For boxes alone, choose «Только короба» (Boxes only) and enter the quantity. For pallet labels alone, select «Только палеты» (Pallets only).",
          },
          {
            kind: "step",
            title: "Select «По палетам» to print one set per pallet",
            text: "Enter the number of pallets and label copies per pallet. Autonom takes the pallet capacity from the shift. In this example, one pallet holds 40 boxes. Positions 1 and 2 are copies of the same pallet SSCC. Positions 3 through 42 are unique box SSCCs. This gives 41 distinct numbers and 42 labels. The sequence repeats for each pallet.",
            image: {
              id: "issue",
              caption: "One set for a pallet of 40 boxes",
            },
          },
          {
            kind: "step",
            title: "Review the quantities and number ranges",
            text: "Click «Проверить выпуск» (Review). Click «К параметрам» (Back to settings) to correct the quantity. Confirm the issue when the details are correct. In this example, the button reads «Выпустить 41 SSCC» (Issue 41 SSCCs).",
          },
          {
            kind: "callout",
            tone: "warning",
            text: "Confirmation reserves the numbers immediately. You cannot undo this step. To print again, open the existing pool.",
          },
        ],
      },
      {
        id: "templates",
        heading: "3. Check both templates",
        blocks: [
          {
            kind: "step",
            title: "Select the printer and range",
            text: "In the pool card, click «Печать на принтере» (Print to printer). Choose a Windows printer. Enter the first and last positions, both inclusive. For the entire set in this example, keep positions 1 through 42. Check that both templates match the label stock in the printer.",
          },
          {
            kind: "step",
            title: "Compare the box and pallet previews",
            text: "Autonom suggests compatible shift templates. Use «Шаблон короба» (Box template) and «Шаблон палеты» (Pallet template) to choose other layouts for this job. The shift settings stay the same. Depending on the fields in the template and the data available, Autonom fills in the product name, GTIN, lot, production and expiry dates, shift number, counterparty and logo.",
            image: {
              id: "templates",
              caption: "Box and pallet templates in a single print job",
            },
          },
          {
            kind: "callout",
            tone: "warning",
            text: "Quantities come from planned capacity. At 12 items per box and 40 boxes per pallet, the planned total is 480 items. If the last box or pallet may be partially filled, choose a template without a quantity for that package.",
          },
          {
            kind: "paragraph",
            text: "Before the shift opens, Autonom uses the current product catalogue. Once the shift opens, it uses the details saved at the start. If you changed the product, production date or lot before starting, check any labels already printed against the shift card.",
          },
        ],
      },
      {
        id: "range",
        heading: "4. Print the set or part of the roll",
        blocks: [
          {
            kind: "step",
            title: "Select positions for one package type",
            text: "In this example, positions 3 through 42 show only the box template. For both copies of the pallet label, select positions 1 and 2. A pool containing only boxes or only pallets shows a single template selector from the start.",
            image: {
              id: "boxes",
              caption: "Positions 3 through 42 contain only box labels",
            },
          },
          {
            kind: "step",
            title: "Send a sample to the printer",
            text: "For a trial, select positions 1 through 3 and click «Отправить на печать» (Print). Test both barcodes with the scanner used on the line. If they scan correctly, confirm printing through position 3 and continue from 4. If a preview fails validation, check the media size in the driver and choose a GS1-128 template for the SSCC. The operator and the individual item's Data Matrix code are unknown at this stage.",
          },
          {
            kind: "callout",
            tone: "info",
            text: "For a file, click «Выгрузить этикетки» (Export labels). Choose CSV or XLSX for custom BarTender layouts. The ready-made 58 × 40 mm PDF contains the barcode and SSCC number. The direct print templates do not apply to this PDF.",
          },
        ],
      },
      {
        id: "receipt",
        heading: "5. Check the roll and confirm printing",
        blocks: [
          {
            kind: "step",
            title: "Check what came out of the printer",
            text: "«В очередь отправлено» (Sent to queue) counts the labels accepted by Windows. Match the last physical label to the «Порядок печати» (Print order) table. Count each copy as a separate position. If the outcome is uncertain, check the queue before resending the job.",
            image: {
              id: "roll",
              caption: "The first two positions belong to the same pallet",
            },
          },
          {
            kind: "step",
            title: "Record the last printed position",
            text: "Click «Отметить печать» (Record printing). If the roll is complete through position 42, enter 42 and click «Сохранить результат» (Save result). If the printer stopped after position 17, save 17. Reopen «Печать на принтере» and check that the first position is 18.",
            image: {
              id: "receipt",
              caption: "Confirming the full roll of 42 labels",
            },
          },
        ],
      },
      {
        id: "handover",
        heading: "6. Hand the labels to the line operators",
        blocks: [
          {
            kind: "step",
            title: "Give each operator a separate section of the roll",
            text: "Apply both copies of the pallet label to the same pallet. Give each box its own label. For offline work, click «Выделить для устройства» (Allocate to device), choose the device and enter a range that includes every copy of each number. Wait for the device to download the allocation before disconnecting.",
          },
          {
            kind: "step",
            title: "Follow the on-screen prompts",
            text: "For «Палета → Короб → Коды», scan the pallet SSCC, the first box SSCC and then the codes on the items in that box. For the next box, scan its label and items. Autonom does not print another label when you close the package.",
          },
          {
            kind: "unordered-list",
            items: [
              "If a label is damaged, find its SSCC in the table and click «Повторная печать» (Reprint). Destroy the damaged copy. The reprint uses the same number.",
              "If you run out, open «Этикетки SSCC» on the shift card and click «Выпустить ещё» (Issue more). A shift configured for its own pool cannot use general pool numbers.",
            ],
          },
          {
            kind: "callout",
            tone: "warning",
            text: "Keep unused shift labels separate from general rolls. Once the shift closes, those numbers cannot be used in another shift.",
          },
        ],
      },
    ],
  },
} as const satisfies LegalDocumentSource["content"];
