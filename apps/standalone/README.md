# @markiro/standalone

Cloud-less Markiro («Markiro Автоном»): the `markiro-host` LAN service with
the master database plus the station and office desktop app. Design:
`docs/superpowers/specs/2026-09-26-standalone-station-design.md`; rules for
changes: [AGENTS.md](AGENTS.md).

## Shift controls

On the line station, «Пауза» returns the operator to «Смены линии». Choosing
«Продолжить» on the same shift resumes the open box, pallet or set.

On an aggregation shift, the carton fills in proportion to the accepted units.
The station shows both the count (for example, «10 из 20») and how many units
remain. Once the box closes, the counter starts at zero for the next box.

«Закрыть смену» shows the local totals before confirmation and again after the
close. Aggregation shows accepted units and closed boxes, plus closed pallets
when palletizing is enabled. Validation counts accepted units and set assembly
counts completed sets. On a shared shift, «Закрыть мою часть» closes this
station’s part. The screen identifies when other stations still have work open.

## Development

1. Start the host (development data stays in `apps/standalone/.markiro-host`):

   `cargo run --manifest-path apps/standalone/Cargo.toml -p markiro-host -- run --data-dir apps/standalone/.markiro-host`

   The log shows the port (45710) and the certificate fingerprint;
   `print-fingerprint --data-dir apps/standalone/.markiro-host` prints it again.

2. Start the app: `pnpm --filter @markiro/standalone tauri dev`. It looks for
   the host at `https://127.0.0.1:45710`. On a fresh host it opens the
   first-run wizard (administrator, organization, SSCC starts, lines); on an
   initialized host it pairs this computer by itself and shows the floor,
   where «Офис» leads to the office sign-in. The pairing is kept in
   `device.json` in the app's local data directory
   (`%LOCALAPPDATA%\app.markiro.standalone` on Windows,
   `~/Library/Application Support/app.markiro.standalone` on macOS); delete
   it to pair again.

   In the office an administrator edits the organization profile, the SSCC
   counters and block sizes, and the office users; a technologist sees the
   organization and SSCC read-only. «Выйти в цех» ends the office session.

## Отчёты об агрегации в «Честный знак»

[Инструкция по работе с Честным знаком в Автономе](https://markiro.app/instruktsii/chestny-znak/)

Перед первой отправкой проверьте ИНН в профиле организации и товарную
группу в карточке товара. Для подписи нужны Windows, КриптоПро CSP и
действующий сертификат УКЭП с доступным закрытым ключом. Обновите хост
перед офисными компьютерами. Предыдущая версия офисного приложения может
отправить отчёт, состав которого совпадает с данными хоста. Для сверки
непривязанного документа или сверки после восстановления копии требуется
обновлённое офисное приложение.

1. В меню **Сервис → Честный знак** выберите контур и сертификат. Если
   полномочия оформлены по МЧД, включите соответствующую опцию. Проверьте
   подключение и сохраните настройки для своего профиля на этом компьютере.
2. В карточке закрытой смены нажмите **Агрегация в Честном знаке**. Выберите
   **Коды в короба**, нажмите **Продолжить** и проверьте контур и состав в
   окне подтверждения. После подписи и успешной обработки можно подать
   отчёт **Короба на палеты** в том же контуре, если все короба этих палет
   вошли в обработанный отчёт. Для старого отчёта может потребоваться снова
   нажать **Проверить статус в ЦРПТ**, чтобы загрузить состав.
3. Если ответ на отправку потерян, найдите документ в журнале «Честного
   знака». Введите его ID и нажмите **Сверить и привязать**. Автоном проверит
   состав, тип и отправителя документа. Кнопка **Снять резерв отправки**
   появляется, пока хост может подтвердить, что отправка ещё не началась.
4. Перед восстановлением копии завершите Автоном на всех рабочих местах,
   с которых могли отправлять отчёты. После восстановления откройте
   Автоном заново и проверьте журнал Честного знака в каждом используемом
   контуре для нужного типа агрегации. Для привязанного документа нажмите
   **Проверить статус в ЦРПТ**. Автоном сверит его состав. Для непривязанной
   попытки укажите ID найденного документа. Если отчёта нет, отметьте, что
   закрыли приложения и затем проверили журнал, и нажмите **Проверил
   журнал: отчёта нет**. Действие сохраняется в аудите. Возобновление
   синхронизации станций не снимает эту проверку.

В True API для зарегистрированного отчёта о формировании упаковки
документировано расформирование самих упаковок. Это отдельный документ
с перечнем кодов упаковок.

Журнал на хосте хранит контур, тип упаковки, попытки, ID и статусы ЦРПТ.
Подписание и авторизация выполняются на офисном компьютере. Подписи,
закрытые ключи и токены не сохраняются в журнале. При замене данных хост
сохраняет журнал старых смен в резервной копии перед импортом. Незавершённые
попытки нужно сначала сверить или снять их резерв. Автоном отправляет отчёты
по коробам и палетам одной закрытой смены. Для табачной, альтернативной
табачной и никотиносодержащей продукции True API использует отдельный формат,
поэтому отправка для этих групп пока недоступна.

[Документация ЦРПТ True API](https://docs.crpt.ru/gismt/True_API/)

## Документы ЧЗ и заказ кодов

В реестре **Производство → Документы ЧЗ** администратор видит заказы
и попытки отправки агрегации, включая прежние попытки и ошибки. Поиск
принимает номер, идентификатор ЦРПТ, GTIN или номер смены. В карточке
агрегации есть исходная смена, история, результат ЦРПТ и технические данные.
Кнопка **Загрузить из ЧЗ** загружает входящие или исходящие документы по
выбранной товарной группе и контуру. Загруженные документы можно искать в
общем реестре. В карточке видны номер ГИС МТ, тип, статус и ошибки из ответа.
Следующую страницу можно загрузить в том же окне.

Чтобы заказать коды, укажите OMS ID и идентификатор соединения в
**Сервис → Честный знак**. Для рабочего и тестового контуров используются
разные идентификаторы. Форму заказа можно открыть в реестре. После выбора
товара Автоном проверяет товарную группу и предлагает допустимые форматы.
В этой версии заказ единиц товара поддерживается для молочной продукции
и для косметики и бытовой химии.

Проверьте заказ и подпишите его на офисном ПК с УКЭП. Если ответ на
отправку потеряется, откройте заказ и сверьте его по идентификатору СУЗ.
Подготовленный заказ можно отменить до начала отправки. Если прервалось
получение, сверка запрашивает уже выделенные блоки. Когда СУЗ перестаёт
выдавать их для закрытого заказа, потребуется сверка в СУЗ.
После выпуска получите коды. Автоном сохраняет их на хосте, поэтому
файл можно выгрузить повторно. Доступны TXT и CSV с полным кодом
маркировки или только с кодом идентификации. Папку с файлом можно открыть
из карточки заказа. Срок получения и срок
для отчёта о нанесении отображаются в карточке, когда Автоном знает дату.

[Руководство по СУЗ 3.0](https://docs.crpt.ru/gismt/files/pdf/API_%D0%A1%D0%A3%D0%97_3.0.pdf)

## Каталог, производство и состав упаковок

В карточке товара откройте **Национальный каталог** и нажмите **Проверить
в ЧЗ**. Статус связан с GTIN, организацией и контуром. В заказе кодов
Автоном проверяет готовность карточки к эмиссии и показывает результат
рядом с товаром. Если требуется PIN сертификата, запустите проверку
кнопкой. Последний результат остаётся виден вместе с датой проверки.

В карточке закрытой смены **Документы производства** позволяют выбрать
отчёт о нанесении или ввод в оборот для товарной группы «Косметика, бытовая
химия и товары личной гигиены». Для нанесения нужны полные коды с
криптохвостом, настроенная СУЗ, срок годности и содержание этилового спирта.
Для ввода в оборот укажите ТН ВЭД и при необходимости разрешительный
документ. Автоном проверяет владельца, статус и родительскую упаковку в ЧЗ
перед подачей. Этот сценарий ввода поддерживает одиночные коды. Документ
появляется в реестре после начала отправки. Статус обновляется из его карточки.

Если ответ потерялся, сначала обновите карточку на компьютере, с которого
отправляли документ. Если нашли запись в Честном знаке или СУЗ, укажите её
ID в карточке. Автоном проверит документ перед привязкой. Когда компьютер
отправки недоступен, завершите на нём процесс Автонома или убедитесь, что
компьютер выключен. Затем проверьте журнал в нужном контуре. Если документа
нет, подтвердите сверку из карточки. Автоном запишет подтверждение в аудит.

В карточке закрытого короба или палеты нажмите **Сверить состав**. Списки
расхождений показывают вложения первой ступени. Для коробов и палет из
закрытой смены можно подтвердить добавление или изъятие вложений в ЧЗ.
После локального расформирования можно подать отдельный документ
расформирования. На сборных складских палетах доступна сверка состава.

## Create a pallet in the office

Open **Поиск кодов → Палеты → Новый палет**. Enter one box SSCC per line or
load a UTF-8 TXT/CSV file with one column and no header (up to 1 MiB and
1000 boxes). Check the list and correct every reported error before creation.
Boxes must be closed, intact, of one product and free of another live pallet;
they may come from different shifts. Demo boxes cannot form a production pallet.

Creation issues a new SSCC and opens the warehouse pallet card with its member
boxes, contents sheet, A4/A5 placard, GIS MT aggregation XML and disaggregation.
The card keeps the generated files. If the host response is lost, use
**Повторить создание** with the same composition to recover the original result.

## Printer label output

In **Рабочее место → Принтеры**, edit a RAW printer and choose **Выдача этикетки**:
**Обычная печать**, **С отделителем** or **С отрезчиком**. The selected mode is
saved on this computer and applied to newly rendered ZPL/TSPL labels. Existing
profiles without a choice retain the printer's configuration. Saved print jobs
replay their original bytes. For Windows driver printing, configure label output
in the printer driver.

## Tests

- Rust: `cargo test --manifest-path apps/standalone/Cargo.toml --workspace`
  (build the webview first — the Tauri crate embeds `dist/`).
- Webview: `pnpm --filter @markiro/standalone test`.
