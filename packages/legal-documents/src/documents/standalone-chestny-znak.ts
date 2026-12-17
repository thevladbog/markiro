import type { LegalDocumentSource } from "../types.js";

export const STANDALONE_CHESTNY_ZNAK_CONTENT = {
  ru: {
    locale: "ru",
    title: "Честный знак: подключение и документы",
    summary:
      "Подключите токен УКЭП к офису Маркиро Автоном, проверьте марки, отправьте документы и получите коды для печати.",
    sections: [
      {
        id: "certificate",
        heading: "1. Подключите токен УКЭП",
        blocks: [
          {
            kind: "paragraph",
            text: "Инструкция для администратора офиса Маркиро Автоном. Для работы с Честным знаком нужны офисный компьютер с Windows, доступ в интернет, КриптоПро CSP и действующая усиленная квалифицированная электронная подпись (УКЭП). При обновлении сначала обновите хост, затем офис.",
          },
          {
            kind: "step",
            title: "Подключите носитель и проверьте сертификат",
            text: "Подключите USB-токен к офисному компьютеру. Если Windows не видит носитель, установите драйвер производителя токена. Войдите в Windows под учётной записью, с которой запускаете Автоном. В КриптоПро CSP проверьте, что сертификат установлен в личном хранилище текущего пользователя и доступен связанный с ним закрытый ключ на токене.",
          },
          {
            kind: "step",
            title: "Выберите сертификат в Автономе",
            text: "Проверьте ИНН в профиле организации. Откройте «Сервис» → «Честный знак», выберите «Тестовый» контур, нажмите «Обновить список сертификатов» и выберите нужный сертификат. Если подписывает представитель, включите «Войти от имени организации по МЧД». Нажмите «Проверить подключение». Если КриптоПро запросит PIN, введите его в окне КриптоПро.",
            expected: "Автоном покажет «Вход в выбранный контур выполнен».",
            image: {
              id: "chz-settings",
              caption: "Сертификат и настройки Честного знака в офисе Автонома",
            },
          },
          {
            kind: "step",
            title: "Настройте СУЗ для заказов кодов",
            text: "В системе управления заказами (СУЗ) выбранного контура откройте «Устройства». Скопируйте OMS ID и идентификатор соединения в блок «Подключение к СУЗ». Нажмите «Проверить СУЗ», дождитесь подтверждения подключения и нажмите «Сохранить». Для рабочих документов выберите «Рабочий», укажите реквизиты рабочего контура, повторите обе проверки и сохраните настройки.",
          },
          {
            kind: "callout",
            tone: "info",
            text: "Настройки подключения хранятся для вашего профиля на этом компьютере. Подпись выполняется здесь же. Для отправки с другого компьютера настройте подключение и УКЭП на нём.",
          },
        ],
      },
      {
        id: "checks",
        heading: "2. Проверьте товар и коды смены",
        blocks: [
          {
            kind: "step",
            title: "Проверьте товар в Национальном каталоге",
            text: "В карточке товара откройте «Национальный каталог» и нажмите «Проверить в ЧЗ». Сверьте статус публикации, готовность к выпуску кодов или вводу в оборот и время проверки. При заказе Автоном также запрашивает сведения о выбранном товаре.",
            image: {
              id: "product-catalog",
              caption: "Статус карточки и готовность товара в Национальном каталоге",
            },
          },
          {
            kind: "step",
            title: "Проверьте коды после закрытия смены",
            text: "Автоном ставит проверку в очередь при закрытии смены. Её выполняет открытый офис на Windows с настроенным подключением и активным сеансом администратора. Если проверка ещё не прошла или КриптоПро требует PIN, откройте отметку «ЧЗ» в списке или карточке смены и нажмите «Запустить проверку».",
          },
          {
            kind: "unordered-list",
            items: [
              "Зелёная «ЧЗ · проверено» означает, что срок годности всех проверенных кодов действует, а статусы позволяют перейти к регистрации произведённых товаров.",
              "Красная «ЧЗ · есть проблемы» ведёт в реестр кодов с фильтром «С проблемами ЧЗ». По каждому коду видны статус, причина и срок годности, если его вернул Честный знак. Кнопка «Все коды смены» возвращает полный список.",
              "Серая отметка показывает, что проверка в очереди, ещё идёт, выполнена не полностью, смена пуста или произошёл сбой. Откройте отметку, чтобы увидеть причину и повторить проверку.",
            ],
          },
        ],
      },
      {
        id: "aggregation",
        heading: "3. Отправьте агрегацию или сверьте упаковку",
        blocks: [
          {
            kind: "step",
            title: "Отправьте коды в коробах, затем короба на палетах",
            text: "Из карточки закрытой смены откройте «Агрегация в Честном знаке». Выберите «Коды в короба» и нажмите «Продолжить». Сверьте смену, контур, ИНН и количество вложений. Нажмите «Подписать и отправить», затем «Проверить статус в ЦРПТ». Перед отправкой «Короба на палеты» дождитесь регистрации отчёта, охватывающего все короба этих палет в том же контуре. У старого отчёта обновите статус, чтобы Автоном получил состав.",
          },
          {
            kind: "step",
            title: "Сверьте состав и подайте изменения",
            text: "В карточке закрытого короба или палеты нажмите «Сверить состав» и сравните списки «Только в Автономе» и «Только в Честном знаке». Для упаковки закрытой смены можно подать добавление или изъятие вложений. После локального расформирования доступно отдельное действие «Расформировать упаковку в ЧЗ». Оно создаёт новый документ. У сборной складской палеты доступна сверка состава.",
          },
          {
            kind: "callout",
            tone: "info",
            text: "Для табачной, альтернативной табачной и никотиносодержащей продукции используйте отдельный формат отчёта в Честном знаке.",
          },
        ],
      },
      {
        id: "production",
        heading: "4. Подайте отчёт о нанесении или ввод в оборот",
        blocks: [
          {
            kind: "paragraph",
            text: "В карточке закрытой смены откройте «Документы производства». В Автономе эта подача доступна для группы «Косметика, бытовая химия и товары личной гигиены».",
          },
          {
            kind: "step",
            title: "Заполните документ и подпишите",
            text: "Для отчёта о нанесении настройте СУЗ, используйте полные коды с криптохвостом, укажите срок годности товара и фактическую объёмную долю этилового спирта. Для «Ввод в оборот · Производство РФ» используйте одиночные коды, укажите код ТН ВЭД ЕАЭС и разрешительный документ, если он необходим для товара. Перед подписью сверьте число кодов, дату производства и контур.",
            image: {
              id: "production-document",
              caption: "Ввод в оборот из карточки закрытой смены",
            },
          },
          {
            kind: "step",
            title: "Проверьте результат",
            text: "Откройте отправленный документ и нажмите «Обновить статус». При ошибке уточните причину в квитанции СУЗ перед новой попыткой. При частичной обработке сверьте принятые и отклонённые коды по квитанции и исправьте ошибки по отклонённым кодам в СУЗ.",
          },
        ],
      },
      {
        id: "registry",
        heading: "5. Работайте с документами в реестре",
        blocks: [
          {
            kind: "step",
            title: "Найдите карточку по типу, статусу или номеру",
            text: "Откройте «Производство» → «Документы ЧЗ». Выберите вкладку, контур, статус или период обновления. Ищите по номеру документа, внешнему ID, GTIN или номеру исходной смены. Откройте строку для просмотра сведений об отправке, результата обработки и ошибок. Из документа, созданного из смены, можно перейти в эту смену.",
            image: {
              id: "chz-documents",
              caption: "Документы ЧЗ с вкладками по типам и фильтрами",
            },
          },
          {
            kind: "step",
            title: "Загрузите документы из Честного знака",
            text: "Нажмите «Загрузить из ЧЗ», выберите товарную группу и направление, затем нажмите «Загрузить документы». Если доступна следующая страница, нажмите «Загрузить ещё». При сбое повторите загрузку после восстановления связи. Уже загруженные документы останутся в реестре. Статус «Отменён» у импортированного документа отражает отмену в Честном знаке.",
          },
        ],
      },
      {
        id: "orders",
        heading: "6. Закажите и выгрузите коды",
        blocks: [
          {
            kind: "step",
            title: "Создайте заказ и получите коды из СУЗ",
            text: "Откройте «Документы ЧЗ» → «Заказы кодов» → «Новый заказ». Заказ единиц товара доступен для молочной продукции, косметики и бытовой химии. Выберите товар, количество, способ выпуска, источник серийных номеров и оплату из доступных вариантов. Если доступно несколько форматов, выберите нужный по подсказке в форме. Собственные серийные номера вводите по одному на строку.",
          },
          {
            kind: "step",
            title: "Проверьте заказ, выпуск и сроки",
            text: "Нажмите «Проверить заказ», сверьте товар, количество и контур, затем нажмите «Подписать и отправить». В карточке нажмите «Проверить статус». После выпуска нажмите «Получить коды» и проверьте счётчик сохранённых кодов. Сверьте «Срок получения кодов» и «Срок отчёта о нанесении», если даты известны. При частичном получении проверьте сроки по блокам.",
          },
          {
            kind: "step",
            title: "Выгрузите TXT или CSV",
            text: "Нажмите «Выгрузить коды». Вариант «С криптохвостом» сохраняет полный код маркировки с разделителями. Вариант «Без криптохвоста» сохраняет код идентификации с GTIN и серийным номером. Сохраните файл и откройте папку из карточки заказа.",
          },
        ],
      },
      {
        id: "print",
        heading: "7. Напечатайте этикетки или сохраните PDF",
        blocks: [
          {
            kind: "step",
            title: "Выберите диапазон и формат",
            text: "В карточке полученного заказа нажмите «Печать этикеток». Укажите «С какого кода» и «Количество этикеток». Значения 1 и 300 отправят коды с 1-го по 300-й включительно. В одном задании доступно до 500 полученных кодов. Выберите формат «Код и товар» 58 × 40 мм, «Только код» 30 × 20 мм, квадрат 20 × 20 мм или круг диаметром 20 мм и проверьте предпросмотр первой этикетки.",
            image: {
              id: "print-labels",
              caption: "Диапазон, шаблон и предпросмотр перед отправкой на принтер",
            },
          },
          {
            kind: "step",
            title: "Отправьте на принтер и подтвердите печать",
            text: "Выберите «На принтер» и очередь установленного принтера Windows. Настройте размер носителя в драйвере и нажмите «Отправить на печать». После выхода этикеток откройте «Печать» → «Задания» → «Подтвердить печать». Укажите фактически напечатанный диапазон. При сбое сверьте очередь и только затем запускайте остаток. Во вкладке «По кодам» видна дата первой подтверждённой печати каждого кода. При повторной печати дата сохраняется.",
          },
          {
            kind: "step",
            title: "Сохраните PDF в выбранном размере",
            text: "Выберите «В PDF», задайте диапазон и шаблон, нажмите «Сохранить PDF». Файл содержит по одной этикетке на страницу. В истории задания появится «PDF сохранён».",
          },
        ],
      },
      {
        id: "recovery",
        heading: "8. Сверьте результат после сбоя",
        blocks: [
          {
            kind: "step",
            title: "Найдите отчёт или документ по исходной отправке",
            text: "Для агрегации найдите отчёт в журнале Честного знака нужного контура. В отчёте исходной смены укажите его ID и нажмите «Сверить и привязать». Для документа производства или изменения упаковки сначала нажмите «Обновить статус» на компьютере отправки. Если нашли документ в Честном знаке или СУЗ, привяжите его по ID в карточке.",
          },
          {
            kind: "step",
            title: "Сверьте заказ или получение кодов",
            text: "В карточке заказа на компьютере отправки нажмите «Сверить заказ» или «Сверить получение». При необходимости найдите заказ по товару и времени в СУЗ выбранного контура.",
          },
          {
            kind: "step",
            title: "Проверьте журнал с другого компьютера или после восстановления",
            text: "Для сверки с другого компьютера завершите процесс Автонома на компьютере отправки. Если восстанавливали резервную копию, завершите Автоном на всех рабочих местах, с которых могли отправлять документы. Проверьте документы затронутых смен и упаковок в журнале нужного контура и подтвердите результат сверки в Автономе.",
          },
        ],
      },
    ],
  },
  en: {
    locale: "en",
    title: "Chestny ZNAK: setup and documents",
    summary:
      "This is an informational translation. The Russian edition is authoritative. Connect a signing token to Markiro Autonom, check marking codes, submit documents and order codes for printing.",
    sections: [
      {
        id: "certificate",
        heading: "1. Connect your signing token",
        blocks: [
          {
            kind: "paragraph",
            text: "This guide is for office administrators. Use a Windows PC with internet access, CryptoPro CSP and a valid qualified electronic signature (УКЭП) on a USB token. When updating Autonom, update the host first and then the office app. The screenshots show the Russian interface. The steps quote the controls you need.",
          },
          {
            kind: "step",
            title: "Check the token and certificate",
            text: "Connect the token to the office PC. If Windows cannot detect it, install the manufacturer's driver. Sign in to Windows with the account you use to run Autonom. In CryptoPro CSP, check that the certificate is in the current user's personal store and that its private key is accessible on the token.",
          },
          {
            kind: "step",
            title: "Select the certificate in Autonom",
            text: "Check the tax ID (ИНН) in the organization profile. Go to «Сервис» → «Честный знак» (Service → Chestny ZNAK). Choose «Тестовый» (Test), click «Обновить список сертификатов» (Refresh certificates) and select your certificate. If you sign under a machine-readable power of attorney, enable «Войти от имени организации по МЧД». Click «Проверить подключение» (Test connection). Enter the PIN in the CryptoPro window if prompted.",
            image: {
              id: "chz-settings",
              caption: "Certificate and connection settings in the office app",
            },
            expected:
              "Autonom displays «Вход в выбранный контур выполнен» (Signed in to the selected environment).",
          },
          {
            kind: "step",
            title: "Set up the order management system (СУЗ)",
            text: "Open «Устройства» (Devices) in the order management system for the selected environment. Copy the OMS ID and connection ID into «Подключение к СУЗ». Click «Проверить СУЗ» (Test connection), wait for confirmation and click «Сохранить» (Save). Before submitting live documents, select «Рабочий» (Production), enter the production credentials, repeat both checks and save.",
          },
          {
            kind: "callout",
            tone: "info",
            text: "Autonom saves connection settings for your profile on this PC and signs documents here. To submit from another PC, configure the connection and signing token on that PC.",
          },
        ],
      },
      {
        id: "checks",
        heading: "2. Check the product and shift codes",
        blocks: [
          {
            kind: "step",
            title: "Check the product in the National Catalogue",
            text: "Open «Национальный каталог» in the product card and click «Проверить в ЧЗ» (Check in Chestny ZNAK). Check the publication status, eligibility for code issuance or introduction into circulation, and the time of the check. Autonom also requests product details when you place an order.",
            image: {
              id: "product-catalog",
              caption: "Catalogue status and eligibility for code issuance",
            },
          },
          {
            kind: "step",
            title: "Check marking codes after closing the shift",
            text: "Autonom queues a check when the shift closes. Keep the Windows office app open with an active administrator session and a configured connection. If the check has not run or CryptoPro needs a PIN, click the «ЧЗ» badge in the shift list or shift card and choose «Запустить проверку» (Run check).",
          },
          {
            kind: "unordered-list",
            items: [
              "Green «ЧЗ · проверено» means all checked codes are within their expiry dates and their statuses allow you to proceed with registration.",
              "Red «ЧЗ · есть проблемы» opens the list filtered to codes with issues. Each row shows the status, reason and expiry date if available. Click «Все коды смены» to see all codes in the shift.",
              "A grey badge indicates a queued, running, incomplete or failed check, or an empty shift. Open the badge to see the reason and retry.",
            ],
          },
        ],
      },
      {
        id: "aggregation",
        heading: "3. Submit an aggregation report or check package contents",
        blocks: [
          {
            kind: "step",
            title: "Register items in boxes before registering boxes on pallets",
            text: "In the closed shift card, open «Агрегация в Честном знаке». Select «Коды в короба» (Items into boxes) and click «Продолжить» (Continue). Check the shift, environment, tax ID and number of items. Click «Подписать и отправить» (Sign and send), then «Проверить статус в ЦРПТ» (Check status). Before submitting «Короба на палеты» (Boxes onto pallets), wait for the registration of a report covering all the boxes on those pallets in the same environment. Refresh older reports to retrieve their contents.",
          },
          {
            kind: "step",
            title: "Compare contents and report changes",
            text: "On a closed box or pallet, click «Сверить состав» (Compare contents). Compare «Только в Автономе» (Only in Autonom) with «Только в Честном знаке» (Only in Chestny ZNAK). For packages from a closed shift you can report added or removed items. After local disassembly, «Расформировать упаковку в ЧЗ» creates a separate disassembly document. For a warehouse pallet assembled from existing boxes, you can compare contents.",
          },
          {
            kind: "callout",
            tone: "info",
            text: "Use the separate report format in Chestny ZNAK for tobacco, alternative tobacco and nicotine-containing products.",
          },
        ],
      },
      {
        id: "production",
        heading: "4. Report code application or introduction into circulation",
        blocks: [
          {
            kind: "paragraph",
            text: "Open «Документы производства» (Production documents) in the closed shift card. Autonom supports this submission for the cosmetics, household chemicals and personal hygiene product group.",
          },
          {
            kind: "step",
            title: "Complete and sign the document",
            text: "For a code application report, configure СУЗ, use full marking codes including the cryptographic suffix, and enter the product expiry date and actual ethyl alcohol content by volume. For «Ввод в оборот · Производство РФ» (Introduction into circulation for Russian production), use individual item codes. Provide the EAEU commodity code (ТН ВЭД ЕАЭС) and any required authorization document. Before signing, check the code count, production date and environment.",
            image: {
              id: "production-document",
              caption: "Introducing goods into circulation from a closed shift",
            },
          },
          {
            kind: "step",
            title: "Check the result",
            text: "Open the submitted document and click «Обновить статус» (Refresh status). If processing fails, read the СУЗ receipt before retrying. For a partial result, check the accepted and rejected codes against the receipt and correct the rejected codes in СУЗ.",
          },
        ],
      },
      {
        id: "registry",
        heading: "5. Find and import documents",
        blocks: [
          {
            kind: "step",
            title: "Find a document by type, status or number",
            text: "Go to «Производство» → «Документы ЧЗ» (Production → Chestny ZNAK documents). Select a tab and filter by environment, status or update period. Search by document number, external ID, GTIN or source shift number. Open a row for submission details, results and errors. If the document originated in a shift, you can open the shift from here.",
            image: {
              id: "chz-documents",
              caption: "Document tabs and filters in the register",
            },
          },
          {
            kind: "step",
            title: "Import documents from Chestny ZNAK",
            text: "Click «Загрузить из ЧЗ», choose the product group and direction, then «Загрузить документы» (Load documents). «Загрузить ещё» loads the next page. If interrupted, retry after reconnecting. Imported records stay in the list. «Отменён» means Chestny ZNAK recorded a cancellation.",
          },
        ],
      },
      {
        id: "orders",
        heading: "6. Order and export marking codes",
        blocks: [
          {
            kind: "step",
            title: "Create a code order",
            text: "Go to «Документы ЧЗ» → «Заказы кодов» → «Новый заказ». Select a dairy, cosmetics or household chemicals product, quantity, issuance method, serial number source and payment option. Follow the format hint. Enter custom serial numbers one per line.",
          },
          {
            kind: "step",
            title: "Check the order and deadlines",
            text: "Click «Проверить заказ». Check product, quantity and environment. Click «Подписать и отправить», then «Проверить статус». Once issued, click «Получить коды» and check how many were saved. Check retrieval and application report deadlines where shown. For partial retrieval, review each block.",
          },
          {
            kind: "step",
            title: "Export TXT or CSV",
            text: "Click «Выгрузить коды». «С криптохвостом» keeps full codes and separators. «Без криптохвоста» keeps the GTIN and serial number. Save the file and open its folder from the order.",
          },
        ],
      },
      {
        id: "print",
        heading: "7. Print labels or save a PDF",
        blocks: [
          {
            kind: "step",
            title: "Choose the range and label size",
            text: "Click «Печать этикеток». To print codes 1–300, enter 1 in «С какого кода» and 300 in «Количество этикеток» (limit 500). Preview «Код и товар» (58 × 40 mm) or «Только код» (30 × 20 mm, 20 mm square or 20 mm round).",
            image: {
              id: "print-labels",
              caption: "Code range, template and first label preview",
            },
          },
          {
            kind: "step",
            title: "Print and confirm the actual range",
            text: "Select «На принтер» and a Windows queue. Set the media size in the driver and click «Отправить на печать». Under «Печать» → «Задания» → «Подтвердить печать», confirm the range actually printed. Check the queue before resuming after a failure. «По кодам» retains the first confirmed print date after reprints.",
          },
          {
            kind: "step",
            title: "Save a PDF at the selected size",
            text: "Select «В PDF», the range and template, then «Сохранить PDF». Each page holds one label. History shows «PDF сохранён» (PDF saved).",
          },
        ],
      },
      {
        id: "recovery",
        heading: "8. Reconcile results after a failure",
        blocks: [
          {
            kind: "step",
            title: "Locate the original submission",
            text: "Find the aggregation report in the correct Chestny ZNAK log. In the source shift report, enter its ID and click «Сверить и привязать» (Reconcile and link). For production or package changes, first click «Обновить статус» on the sending PC. Link the ID found in Chestny ZNAK or СУЗ in the document card.",
          },
          {
            kind: "step",
            title: "Check the order or code retrieval",
            text: "On the sending PC, open the order and click «Сверить заказ» (Check order) or «Сверить получение» (Check retrieval). Use the product and order time to look it up in СУЗ.",
          },
          {
            kind: "step",
            title: "Reconcile from another PC or after a restore",
            text: "Quit Autonom on the sending PC. After a restore, quit it on every PC used for submissions. Check affected shifts and packages in the correct environment's log and confirm the result in Autonom.",
          },
        ],
      },
    ],
  },
} as const satisfies LegalDocumentSource["content"];
