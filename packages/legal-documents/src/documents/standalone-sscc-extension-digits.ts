import type { LegalDocumentSource } from "../types.js";

export const STANDALONE_SSCC_EXTENSION_DIGITS_CONTENT = {
  ru: {
    locale: "ru",
    title: "Офис: цифры расширения SSCC для коробов и палет",
    summary:
      "Настройте цифры расширения для организации и контрагентов в Маркиро Автоном. Проверьте, с какого номера продолжится выпуск этикеток при смене цифры.",
    sections: [
      {
        id: "owner",
        heading: "1. Решите, чьи номера использовать",
        blocks: [
          {
            kind: "paragraph",
            text: "Цифра расширения — первая цифра 18-значного SSCC. Обозначение (00) на этикетке в этот номер не входит. В Автономе за коробами и палетами закрепляют разные цифры от 0 до 9. По умолчанию для коробов используется 0, для палет — 1.",
          },
          {
            kind: "unordered-list",
            items: [
              "Если меняется нумерация всего предприятия, откройте «Организация» → «SSCC». Эти настройки действуют и для контрагентов без собственной нумерации.",
              "Если только один заказчик выделил вашему складу цифры 2 для коробов и 3 для палет, настройте их в его карточке. Нумерацию организации оставьте прежней.",
            ],
          },
          {
            kind: "callout",
            tone: "info",
            text: "Войдите в офис как администратор. До перехода на новые цифры обновите хост, рабочие места и ТСД. Уточните у владельца номеров префикс GS1, цифры и свободные диапазоны, в том числе для других складов и программ.",
          },
        ],
      },
      {
        id: "organization",
        heading: "2. Задайте цифры для организации",
        blocks: [
          {
            kind: "step",
            title: "Проверьте смены на всех линиях",
            text: "Сохранить новые цифры можно, когда нет запланированных и открытых рабочих смен. Если поля недоступны, проверьте список смен на всех линиях. Дождитесь окончания работы и измените цифры до планирования следующих смен. Демосмены настройку не блокируют.",
          },
          {
            kind: "step",
            title: "Откройте «Организация» → «SSCC»",
            text: "В разделе «Цифры расширения SSCC» укажите по одной цифре для короба и палеты. Например, введите 2 в поле «Цифра расширения короба» и 3 в поле «Цифра расширения палеты». Нажмите «Сохранить цифры». В таблице «Счётчики номеров» проверьте префикс и обе строки. Для организации Автоном берёт первые девять цифр GLN.",
            image: {
              id: "digits",
              caption: "Цифры 2 и 3 для новых упаковок и сохранённые счётчики для 0 и 1",
            },
          },
        ],
      },
      {
        id: "counter",
        heading: "3. Проверьте следующий номер",
        blocks: [
          {
            kind: "paragraph",
            text: "Для каждой пары «префикс и цифра расширения» Автоном ведёт отдельный счётчик. В новом диапазоне первый номер короба обычно равен 1, палеты — 0. Поле «Следующий номер» показывает, с чего начнётся новый блок. В него вводят порядковый номер, а не весь SSCC.",
          },
          {
            kind: "step",
            title: "Продолжите нумерацию после другой программы",
            text: "Если другая программа выдала номера коробов по 259 включительно и не оставила резерва, первый свободный номер — 260. Если в нужной строке стоит меньшее значение, нажмите карандаш, укажите 260 и нажмите «Сохранить». Повторите проверку для палет.",
            image: {
              id: "serial",
              caption: "Переход к номеру 260 для коробов выбранного префикса",
            },
          },
          {
            kind: "callout",
            tone: "warning",
            text: "Счётчик можно только увеличить. Последняя напечатанная этикетка не всегда показывает границу занятого диапазона. Устройства могли получить блоки заранее, а офис мог выпустить пул. Уже выданные номера остаются за ними.",
          },
        ],
      },
      {
        id: "counterparty",
        heading: "4. Настройте отдельную нумерацию контрагента",
        blocks: [
          {
            kind: "step",
            title: "Откройте «Организация» → «Контрагенты»",
            text: "Нажмите карандаш в строке контрагента и включите «Своя нумерация SSCC». Если настройка заблокирована, проверьте запланированные и открытые рабочие смены именно этого контрагента. Другие карточки остаются доступны.",
          },
          {
            kind: "step",
            title: "Проверьте префикс и оба счётчика",
            text: "В поле «Префикс SSCC» выберите один префикс для коробов и палет. Единственный префикс GS1 Автоном подставит сам. Если список пуст, программа предложит первые девять цифр GLN контрагента. Если префиксов несколько, выберите согласованный с заказчиком. Укажите разные цифры расширения и проверьте поля «Следующий номер короба» и «Следующий номер палеты». Нажмите «Сохранить».",
            image: {
              id: "partner",
              caption:
                "Пример для контрагента с префиксом 4601234. Следующие номера — 260 для коробов и 80 для палет",
            },
          },
        ],
      },
      {
        id: "check",
        heading: "5. Проверьте нумерацию перед запуском",
        blocks: [
          {
            kind: "step",
            title: "Синхронизируйте рабочие места и ТСД",
            text: "Сохраните настройки до планирования смены. Перед выпуском пула сверьте владельца, префикс и цифры. Ранее выданные SSCC не изменятся.",
          },
          {
            kind: "step",
            title: "Проверьте складскую палету",
            text: "Если все короба из смен одного контрагента с собственной нумерацией, палета получит его SSCC. Для смешанных палет и контрагентов без своей нумерации действует нумерация организации.",
          },
          {
            kind: "step",
            title: "Как возобновляется нумерация",
            text: "Для цифры 0 следующим номером был 260. Вы перешли на 2 и дошли до 300. При возврате на 0 с тем же префиксом Автоном сам подставит 260, если диапазоном больше никто не пользовался.",
          },
          {
            kind: "callout",
            tone: "warning",
            text: "При совпадении префикса и цифры счётчик общий. Пока он занят сменой, сдвинуть его нельзя. При пересечении диапазонов уточните префикс и цифры у владельца.",
          },
        ],
      },
    ],
  },
  en: {
    locale: "en",
    title: "Office: SSCC extension digits for boxes and pallets",
    summary:
      "This is an informational translation. The Russian edition is authoritative. Set extension digits for your organization and its counterparties in Markiro Autonom. Check which serial number will be used when you switch back to a previous digit.",
    sections: [
      {
        id: "owner",
        heading: "1. Decide whose numbers to use",
        blocks: [
          {
            kind: "paragraph",
            text: "The extension digit is the first digit of the 18-digit SSCC. The (00) printed before it is separate. Autonom uses different digits from 0 to 9 for boxes and pallets. The defaults are 0 for boxes and 1 for pallets.",
          },
          {
            kind: "unordered-list",
            items: [
              "For a site-wide change, open «Организация» → «SSCC» (Organization → SSCC). These settings also apply to counterparties without their own numbering.",
              "If just one customer has assigned your warehouse 2 for boxes and 3 for pallets, enter these digits in that customer's record. Leave the organization settings unchanged.",
            ],
          },
          {
            kind: "callout",
            tone: "info",
            text: "Sign in to the office app as an administrator. Update the host, workstations and handhelds before switching digits. Ask the number owner to confirm the GS1 prefix, extension digits and available ranges across all warehouses and systems. The screenshots show the Russian interface.",
          },
        ],
      },
      {
        id: "organization",
        heading: "2. Set the organization's digits",
        blocks: [
          {
            kind: "step",
            title: "Check shifts on all lines",
            text: "You can save new digits when there are no planned or open production shifts. If the fields are locked, check every line. Wait for work to finish and change the digits before scheduling the next shifts. Demo shifts do not lock these settings.",
          },
          {
            kind: "step",
            title: "Open «Организация» → «SSCC»",
            text: "Under «Цифры расширения SSCC» (SSCC extension digits), enter one digit for each package type. For example, enter 2 in «Цифра расширения короба» (Box extension digit) and 3 in «Цифра расширения палеты» (Pallet extension digit). Click «Сохранить цифры» (Save digits). Check the prefix and both rows under «Счётчики номеров» (Counters). Autonom uses the first nine digits of the organization's GLN.",
            image: {
              id: "digits",
              caption: "Digits 2 and 3 for new packages, with counters retained for 0 and 1",
            },
          },
        ],
      },
      {
        id: "counter",
        heading: "3. Check the next serial number",
        blocks: [
          {
            kind: "paragraph",
            text: "Autonom keeps a counter for each combination of prefix and extension digit. A new range normally starts at 1 for boxes and 0 for pallets. «Следующий номер» (Next number) is the start of the next block. Enter only the serial number here.",
          },
          {
            kind: "step",
            title: "Continue a range used by another system",
            text: "Suppose the previous system issued box numbers through 259 and reserved no higher numbers. The next available number is 260. If the matching row shows a smaller value, click its pencil icon, enter 260 and click «Сохранить» (Save). Check the pallet counter separately.",
            image: {
              id: "serial",
              caption: "Setting the next box number to 260 for the selected prefix",
            },
          },
          {
            kind: "callout",
            tone: "warning",
            text: "You can only increase the counter. The last printed label may be below the highest reserved number. Devices may already hold blocks and the office may have issued a pool. Those allocations stay in place.",
          },
        ],
      },
      {
        id: "counterparty",
        heading: "4. Set up a counterparty's own numbering",
        blocks: [
          {
            kind: "step",
            title: "Open «Организация» → «Контрагенты» (Organization → Counterparties)",
            text: "Click the pencil icon in the counterparty's row and enable «Своя нумерация SSCC» (Own SSCC numbering). If the setting is locked, check for planned or open production shifts for this counterparty. You can still edit other counterparties.",
          },
          {
            kind: "step",
            title: "Check the prefix and both counters",
            text: "Use one «Префикс SSCC» (SSCC prefix) for both boxes and pallets. Autonom selects a single GS1 prefix automatically. If the list is empty, it suggests the first nine digits of the counterparty's GLN. If the list has several entries, choose the prefix agreed with the customer. Enter different extension digits. Check «Следующий номер короба» (Next box number) and «Следующий номер палеты» (Next pallet number), then click «Сохранить» (Save).",
            image: {
              id: "partner",
              caption:
                "Counterparty prefix 4601234 with next numbers 260 for boxes and 80 for pallets",
            },
          },
        ],
      },
      {
        id: "check",
        heading: "5. Check the settings before starting",
        blocks: [
          {
            kind: "step",
            title: "Sync workstations and handhelds",
            text: "Plan the shift after saving the settings. The shift takes its numbering settings when you create it. For a shift with preprinted labels, check the owner, prefix and digits before issuing the pool. Previously issued SSCCs stay the same.",
          },
          {
            kind: "step",
            title: "Check warehouse pallets",
            text: "If all boxes belong to a single counterparty with its own numbering, the warehouse pallet uses that counterparty's SSCC settings, even across several shifts. For a mixed pallet or a counterparty without its own numbering, Autonom uses the organization's settings.",
          },
          {
            kind: "step",
            title: "Check the saved counter when switching back",
            text: "Suppose «Следующий номер» showed 260 for digit 0. You switched to digit 2 and issued numbers through 300. When you return to digit 0 with the same prefix, Autonom shows 260 again, provided nobody else used that range. You do not need to re-enter it.",
          },
          {
            kind: "callout",
            tone: "warning",
            text: "Matching prefixes and extension digits share a counter. You cannot advance a shared counter while a shift is using it. If Autonom reports an overlap, check the prefixes and digit assignments with the number owner before issuing labels.",
          },
        ],
      },
    ],
  },
} as const satisfies LegalDocumentSource["content"];
