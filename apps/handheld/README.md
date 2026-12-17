# Markiro Handheld (ТСД)

Native Android app for industrial handheld terminals. Design: `docs/design-briefs/10-tsd-handheld.md`;
slices: `docs/superpowers/specs/2026-09-10-handheld-foundation-design.md` (pairing, sign-in, hub) and
`docs/superpowers/specs/2026-09-10-handheld-shift-validation-design.md` (shifts, scans, sync, close) and
`docs/superpowers/specs/2026-09-10-handheld-inventory-check-design.md` (inventory check) and
`docs/superpowers/specs/2026-09-10-handheld-printing-design.md` (printing) and
`docs/superpowers/specs/2026-09-10-handheld-aggregation-boxes-design.md` (box aggregation) and
`docs/superpowers/specs/2026-09-11-handheld-duplicate-dm-design.md` (duplicate Data Matrix).

## Two backends: cloud and host

One APK serves two modes, chosen at pairing: the cloud (as before) or the host of
"Markiro Avtonom" on the site LAN (`device_config.backend` is `cloud` or `host`; a device is
never both). Host mode pairs by IP and one-time code or by the office's DataMatrix, sends
business requests only over HTTPS with the host's pinned self-signed certificate fingerprint, and has no
inventory, write-offs or replacement. Manual app update checks and downloads remain
available in Settings → About device: they use the public release channel without
host or cloud device credentials. Hardware acceptance steps:
`docs/runbooks/standalone-handheld-checklist.md`. Scoped notes: "Host mode" in `AGENTS.md`.

### Marked sets in host mode

This build uses host protocol 9. Upgrade Avtonom to 1.7.0 or later before
updating the handhelds paired to it.
In «Новая смена», scan the set's EAN or Data Matrix, or select the set from the
catalogue. The work screen keeps the shift's frozen recipe and each item's
count. Scan the package Data Matrix after all components are present. The
unfinished assembly survives restart. A completed set enters the local sync
queue and is sent to the host when connectivity returns.
When the office disassembles an accepted set, the next successful host sync
frees its component marks for another assembly or for box aggregation. The original packaging code
remains claimed.
In an Автоном aggregation shift, a mark known to belong to an active set is recorded
in the scan journal as a duplicate outside the box. The terminal checks local claims
first and uses a short host lookup when connected. If the host cannot answer, the
scan follows the normal offline path and the host can report a conflict on sync.

### Preprinted SSCC labels in host mode

Choose «Этикетки SSCC» in an aggregation shift. A compatible host offers general
stock and shift-only stock, which the office issues and replenishes. The order
can put the box before or after its marks. With pallets enabled the pallet can
also precede, separate or follow the first two steps. A last-position pallet is
scanned after its last box. Early closure keeps the actual count and asks for any
missing label. Finish open packs before closing the shift.

Tap the next-scan hint to inspect stock and refresh offline assignments. Only
labels reserved for this device and this shift can be used without the host.
If a claim loses its reply, reconnect and scan the same label again. The device
keeps the original request across restarts and blocks shift closure until the
host resolves it. After a host restore, re-scan labels held by open drafts.
Scanned marks and closed packs stay on the device. Counts remain hidden if a
lost reply makes the stock uncertain, until a fresh stock check succeeds.

For warehouse work select the pallet-first or boxes-first sequence before
starting a pallet. Removing a box or losing one to a server conflict cancels a
pending request for the final pallet label. Scan a replacement or confirm the
new quantity. The ordinary print-on-close option remains available.

Room 30 adds the frozen source and order to the shift mirror. Used grants,
unfinished label scans and retry identities live in business metadata separate
from automatic serial ranges. A preprinted closure resolves the label locally
without a print job and uses its one-serial block for host sync.

## Build and test

    ./gradlew testDebugUnitTest lintDebug assembleDebug
    adb install -r app/build/outputs/apk/debug/app-debug.apk

Requires JDK 17 and the Android SDK (platform 35); point `local.properties` at it
(`sdk.dir=…`, the file is gitignored). Fonts are bundled (see FONT-LICENSES.md;
`tools/fetch-fonts.sh` re-downloads them).

Unit tests use one 512 MiB JVM at a time and restart it after 25 test classes to
bound retained Robolectric/Room state across the full suite. An out-of-memory
failure exits the test worker immediately. This profile applies to both CI and
the signed-release workflow; the Gradle daemon's separate heap setting does not
set the test worker's heap.

## Device replacement drain

Room v20 adds a durable replacement intent and exact readiness/closure request bodies.
An authenticated versioned intent retires only device grants, blocks new shifts,
inventories, write-offs and warehouse box attachments, and leaves existing task completion,
warehouse pallet closure/removal, printing recovery and sync workers available. The hub shows
each pending channel, conflicts, unknown printing and active tasks. Warehouse membership and removal queues count toward pending boxes;
unacknowledged membership rejections count as conflicts. Existing inventory snapshots cannot
be replaced while draining.

A missing intent or `none` response never clears saved drain. Cancellation releases new
work only after the exact credential-bound acknowledgement is committed locally; lost
responses retry the saved request. A `closed` tombstone keeps source new work disabled.
Delayed configuration and grant responses cannot restore authority across these transitions.
Credential rotation retains the old evidence and refuses to acknowledge it with a new
generation. Room migration preserves recovery journals and prepared bytes, including
previous-version grant-readiness outbox requests.

Unit/Robolectric, Room restart and MockWebServer checks verify these software boundaries.
They do not establish vendor scanner, physical printer or production TSD acceptance.

## Debug aids (debug build only)

- The pairing screen has an editable server address; point it at the local API
  (`http://10.0.2.2:3000` from the emulator). Debug builds allow plain HTTP.
- Any flow accepts a broadcast scan:

      adb shell am broadcast -a app.markiro.handheld.DEBUG_SCAN --es data "48124812"

  Settings → Сканер also has a text field that submits a scan.

## Active shift on the hub

The joined, locally cached shift appears above the mode tiles with its product,
line, mode and progress. **Continue** re-enters that shift the same way the list
does (`enter`, then a fresh bundle), so a GLN, serial block or template changed in
the cabinet after entry reaches the device; offline it falls back to the cached
bundle, and a refused entry shows the list's own states. The **Shift** tile opens
all available shifts. Leaving or locally closing the shift removes the card.

On a compatible «Автоном» host, **Смена → Новая смена** lets the signed-in
operator create and open a shift on the handheld's assigned line. Pick a
product by name/GTIN or scan it, choose validation or aggregation (with or
without pallets), and set the shift date separately from the production date.
The plan is optional. The host assigns the number ending in `/M`.
Creation requires the host connection. The device keeps the draft and retries
an unconfirmed request with the same ID. If creation succeeded but entry
failed, **Открыть смену** retries entry without creating another shift.
On hosts that support handheld lot numbers, enabling **Use lot numbers** in the
organization profile adds an optional **Lot number** field. Russian and Latin
letters and digits retain their case and leading zeros. Aggregation with a
number requires compatible label layouts. The device keeps the lot from the
shift's frozen snapshot for offline box and production-pallet printing.

An aggregation shift whose bundle carried no SSCC block warns on this card and on
the work screen from entry — «В организации не задан GLN» or «У контрагента-эмитента
нет GLN», with where in the cabinet to fix it — rather than on the twentieth scan.

The card uses the work screen's accepted-unit counter: the larger of the server's
`acceptedUnits` and this handheld's accepted code count. A server snapshot carries
its fetch time and survives a failed refresh while the hub remains open. Without
that total (including aggregation summaries, which report closed-box output), the
card explicitly says **On this handheld**. It never substitutes a box count for
units or invents a terminal count from the operator roster. A missing/non-positive
plan hides the percentage and bar; exceeding the plan keeps the real count and
percentage while capping the bar at 100%.

Summary requests run every 30 seconds while the hub is observed and stop after a
five-second subscriber grace period. The card is immediately usable from local
data while the first request is pending or the device is offline.

## Shift walk-through against the local API

1. In the cabinet create a product with a GTIN, a line and a validation shift on that
   line; add the handheld as «ТСД» on the same line and pair it.
2. Hub → Смена → pick the shift. Send scans; a GS separator must be quoted for the
   remote shell (the app replaces `<GS>` with U+001D):

       adb shell "am broadcast -a app.markiro.handheld.DEBUG_SCAN --es data '010460068200001321abc<GS>93AbCd'"

   The same code twice is «ДУБЛЬ», another GTIN is «ЧУЖОЙ ГТИН», anything else is
   «НЕВЕРНЫЙ КОД».
3. Scans queue in `outbox` and go to `POST /station/scans` in batches of 100 («Очередь N»
   in the status strip). `adb shell svc wifi disable` shows the offline banner with the
   count; re-enable and watch it drain.
4. «Ещё» → «Закрыть смену» closes the shift from the device; a plan mismatch asks for a
   reason. On a host with several devices in one shift the item reads «Закрыть свою
   часть»: the device closes only its own part, the shift closes with the last one (or
   from the office), and only the last closer is asked for a reason.

The KM parser is verified against `app/src/test/resources/km-fixtures.json`, generated by
`pnpm --filter @markiro/domain fixtures:km`; regenerate it whenever
`packages/domain/src/gs1/km.ts` changes (a domain test fails otherwise).

Both languages ship with every screen: `res/values/strings.xml` (Russian) and
`res/values-en/strings.xml`; lint treats a missing translation as an error, and the
Robolectric tests run under `ru-RU`.

## Inventory walk-through against the local API

1. In the cabinet create an inventory in `check` mode (a Chestny ZNAK export with a few codes),
   start it, and pair the handheld on the same line.
2. Hub → Инвентаризация → the task (or «Показать другие линии» for another line, confirmed on
   screen). The snapshot downloads once; the download resumes after a restart.
3. Scan units or an SSCC box label:

       adb shell "am broadcast -a app.markiro.handheld.DEBUG_SCAN --es data '00346006820000000014'"

   Verdicts: ПРИНЯТО, ДУБЛЬ (this or another terminal), ЗАЩИЩЁН, НЕ УЧАСТВУЕТ, РАСХОЖДЕНИЕ,
   НЕВЕРНЫЙ КОД. The first scan adopts the code's production date; a later code with another
   date opens the mismatch sheet.
4. Events queue in `inventory_outbox` and go to `POST /station/inventories/:id/event-batches`;
   other terminals' claims arrive through `GET …/progress` every 15 s.
5. «Ещё» → «Выйти из задания» drains the queue and posts `leave`; the cabinet closes the inventory.

The classifier and the batch digests are verified against
`app/src/test/resources/inventory-fixtures.json`
(`pnpm --filter @markiro/domain fixtures:inventory`).

## Printing

The handheld renders labels itself. `core/label` is a Kotlin port of the ZPL and TSPL emitters in
`packages/domain`, pinned to them by fixtures: run
`pnpm --filter @markiro/domain fixtures:labels` after changing either side, and
`app/src/test/resources/label-fixtures.json` is what the Kotlin tests assert against.

Text inside printable ASCII is emitted as native printer commands and matches the TypeScript source
character for character. Text outside it, which on this market means every Cyrillic product name, is
rasterized with Android's font engine using the same bundled IBM Plex Sans/Mono regular and bold
fonts as the station. Glyph antialiasing can differ between engines: the station and the
cabinet editor share one implementation and are deliberately identical to each other, and this is a
third. The fixtures pin command framing and bitmap dimensions for those cases, never glyph pixels.

Linear barcodes are not encoded on the device: both emitters hand the payload to a native printer
command, so bar quality is the printer's business and carries no risk from the port.

The marking-code Data Matrix is the exception, and it is encoded here (`core/barcode`) and sent as a
bitmap. TSPL's own `DMATRIX` command cannot carry the FNC1 flag, so a natively printed symbol would
be a plain Data Matrix rather than a GS1 one — a wrong code on a product. Symbol sizing,
Reed–Solomon and module placement come from ZXing; the GS1 codeword framing around them is ours,
because no library provides it. For that element, and only that element, a template's `sizeMm` is
the whole symbol square rather than a module width.

Unlike the emitters, this encoder is deliberately **not** byte-pinned to `packages/domain`, which
encodes through bwip-js: nothing ever compares one device's label bytes with another's, so the
contract is that the printed symbol decodes to the right payload. `DataMatrixTest` asserts exactly
that, by decoding the finished symbol with ZXing's decoder and expecting the marking code back with
its leading GS1 flag and every separator intact. What no test here can show is whether a printed
symbol scans: module size against a real print head and real scanner optics is hardware validation.

Printers live only on this device. Settings → «Принтеры» keeps named Wi-Fi and Bluetooth
profiles with their language and DPI. Pair Bluetooth printers in Android's Bluetooth settings first.
On Android 12 and newer, tap «Разрешить» on the Bluetooth printer screen to grant «Устройства
поблизости». If Android no longer shows the prompt, use «Открыть настройки приложения» to grant
access and return to the printer list.
For a Bluetooth printer, the app allows up to five seconds to open the connection
and up to five more for the status exchange. If it gets no response, the profile
form shows the error and allows another check. During Bluetooth printing, each
chunk has its own five-second deadline. A stalled transfer leaves the print
outcome unknown for the operator to resolve.
The hub and settings name the purposes affected by a known
printer refusal; test and production status from an old snapshot cannot overwrite an edited endpoint.
«Назначения» selects a printer independently for **Короб**,
**Дубль кода**, and **Паллета**. One printer may serve all three. Adding a profile never changes
assignments; «Не назначен» never falls back to another profile. Test printing belongs to the
explicitly opened profile and leaves all three assignments intact. The TSPL
test uses the media size and gap already calibrated on the printer.

Room v13 adds `printer_assignments` and `print_destinations`. On upgrade, only the previously
selected profile receives all three purposes once; other saved profiles and queued work survive.
The upgrade follows the unchanged v11→v12 validation-occurrence migration, preserving its receipt
and history facts before adding printer routing at v12→v13.
Without a selected profile, all purposes remain unassigned. A destination is saved before a new
attempt can send. Changing, removing or reassigning a profile preserves prepared work's saved name,
address, language and DPI. «Другой принтер» in recovery explicitly replaces one label's destination;
previous snapshots remain local. Old jobs without a destination bind only when explicitly resumed. A job interrupted after preparing
its bytes returns to «Этикетка подготовлена» with an explicit Continue action; it never sends on startup.
Completed duplicate destinations are removed only with that job’s existing fully-settled retention
transaction. Recovery observes only the current labels, rather than loading the historical job list.
Status and output on a normalized physical endpoint are serialized, including profile tests.

The profile test label carries Cyrillic text and an SSCC barcode. A test retry keeps its original
profile snapshot even if that profile is edited while the outcome is unknown.

A send has three outcomes and the last two differ in a way that matters: refused means nothing was
printed and we know it, unknown means the bytes may or may not have arrived. Nothing resends from
unknown on its own, because a retry could put a second label on a box the server already accepted.
Only a person who has looked at the printer resolves it.

Delivered means the bytes left the device, and over a raw printing port it cannot mean more. Neither
printer language acknowledges a job, and the kernel accepts a whole label into its send buffer
whether or not the printer is still listening, so a network printer that disappears mid-job is not
always visible to the app. A lost Bluetooth link is, because that stack fails the write. This was
measured against a printer that drops the link partway through, and it is why the operator confirms
what came out rather than being told the label printed.

The status query runs before every send. Neither printer language acknowledges a job afterwards, so
without asking first the only failure this app could ever report is silence.

## Site-wide label reprint

The hub's «Перепечать» works without entering a shift, in cloud and host modes.
Choose a reason once, then scan a complete marking code or SSCC. Each lookup
immediately prints the existing unit, box or pallet label, including objects made
by other devices and closed shifts. Manual input uses one «Найти и напечатать»
action. Unavailable, released or disassembled objects are refused; missing
historical fields are never silently replaced with current shift data.

The gear on the reason screen opens the existing printer settings. Assign
«Коды маркировки», «Коробка» and «Паллета» there and choose their label templates.
The catalogue can refresh from either backend without entering a production shift.
Host mode still does not support automatic Data Matrix duplication on shift
acceptance; the separate site-wide reprint flow supports unit labels.

Room 24 introduced `site_reprint_jobs` and `site_reprint_audit`; Room 25 adds audit
lookup indexes while preserving saved jobs and envelopes. Before sending, a job
freezes its source, operator/owner/generation, reason, printer, layout and bytes.
A definite pre-send failure can be retried or cancelled. Unknown delivery blocks
new jobs until an explicit repeat (with a duplicate-copy warning) or a matching
verification scan; verification never prints. Interrupted sends recover as unknown.
Retries replay the frozen bytes and destination even after settings change.

Audit upload runs independently of printing, preserving event IDs and causal
sequence. Its pending/rejected records appear in the existing sync queue; upload
retries never send printer bytes. Dataset replacement archives unresolved evidence
under `site_reprint_evidence:` with its original ownership, then clears business
jobs; archived evidence is never rebound or automatically replayed.

Automated tests cover Room migration, journal recovery, scanner lifecycle and
native Compose layouts at 320/360 dp. Physical label readability, vendor scanning,
printer delivery and live LAN/cloud operation require separate device acceptance.

## Duplicate Data Matrix

A shift whose validation policy is `duplicate_dm` prints a copy of the marking code
for every accepted unit. The handheld now advertises `validation-dm-duplicate-v1`, so
the server lets it enter such a shift at all; without that capability it answers
`409 STATION_UPDATE_REQUIRED` and the shift is unreachable.

**One job at a time.** An accepted unit becomes a job, and a second unit scanned while
that job is unresolved is refused with words and the error signal — never silently
dropped. The operator is holding a physical sticker, and accepting the next unit first
would leave two labels and no way to tell which belongs to which. What the next trigger
pull means is decided by the open job:

| Open job                          | The scan is              |
| --------------------------------- | ------------------------ |
| none, or the last one `completed` | a new unit               |
| `prepared` or `sending`           | refused — «идёт печать»  |
| `awaiting_verification`           | the verification         |
| `delivery_unknown`                | the verification         |
| `failed_before_send`              | refused — reprint or fix |

**Verification takes over the screen.** After a successful send with required verification,
the handheld asks to scan the printed label, showing the serial without its crypto tail.
Matching the complete code briefly confirms success and returns to work. “Skip verification”
records `verification_skipped` with the current operator and time, atomically settles the job
as `verificationOutcome=skipped`, and allows the next unit. It never counts as verified.
The waiting screen is restored from the job after restart. A skip is unavailable before a
successful send or when delivery is unknown; those states keep their print recovery flow.

Deploy the API and cabinet with support for `verification_skipped` **before distributing this
APK**. The previous API strictly rejects unknown event kinds. Old clients' events remain valid.

The scan feed and last-scan zone show the same shortened serial; display formatting strips
anything after GS even when parsing fails. Full scan bytes remain in the journal and are used
unchanged for printing and label verification. Total, this handheld, errors and duplicates
use separate counters with labels above their values.

**The bytes are prepared once and replayed**, never re-rendered — the opposite of the
box label, which re-renders because «Другой принтер» may speak another language. The
server holds a digest of these exact bytes and the domain refuses a reprint that alters
them. A prepared attempt keeps the destination that produced those bytes. Changing an assignment
therefore affects future jobs. An explicit replacement in recovery must match the saved language
and DPI or fails before sending (`printer_changed`); choosing a replacement still requires the
existing reprint reason. Unknown delivery can never be retried by an ordinary send.

**An unknown delivery is resolved by scanning the sticker**, under either policy — the
domain accepts `verified` out of `delivery_unknown` even when verification is `none`.
That answers the operator's real question (did a label come out?) without putting a
second sticker on the same unit. A reprint is the fallback and carries its reason:
never printed, damaged or lost.

**Retention runs in two steps at shift close.** Bytes are removed unless the job’s acceptance
is still pending or conflicting. Those jobs retain their print evidence until reconciliation.
Other rows go only once the server holds every one of their events and the job is completed. Closing never waits on the queue — an unresolved job is warned about,
the shift closes, and its events still sync.

The event projection is pinned to `packages/domain` by a fifth fixture set
(`pnpm --filter @markiro/domain fixtures:product-labels`). The server validates the same
events, so a divergence would show up as labels that print and then never settle.

An event carries only what the protocol admits. `failed_before_send` names
`printer_unconfigured` and `printer_changed`; `delivery_unknown` names
`transport_failed`, `persistence_failed` and `interrupted`. The printer's own
words — «нет бумаги», «открыта головка» — stay on the job row and never reach the
wire: an event describes what happened to the LABEL, and sending a stray code
makes the server reject the whole batch, which wedges the queue for scans and
shift closures too. A printer that refuses before the send therefore records no
event at all and leaves the attempt `prepared`, which is also what lets «Повторить
печать» work once the paper is back.

`acceptedAt` on an event is the SCAN's own `scannedAt`, not a fresh reading of the
clock: the server joins an event to its accepted code on
`codes.scannedAt = event.acceptedAt`.

**Not proven by any test here:** that a printed duplicate scans. Verification checks
exactly that at runtime, but an emulator's stand-in scan exercises the state machine,
not print quality. Only a real printer and a real scanner settle it.

## Aggregation

An aggregation shift fills boxes. Units scanned into the open box are stamped with its device-local
`boxId`, which travels to the server as `items[].boxId`; the box's closure travels in the same batch
as `boxes[]`. There is no server change and no second protocol: the handheld is a peer terminal of a
shift the station already knows how to be.

**A serial is burned at close, never at open.** A box closed empty by mistake, and a box abandoned at
shift end, then cost nothing. Serials come from `sscc_pool`, this device's own block from the shift
bundle, refilled by fetching the bundle again — the server hands out a new block once the old one is
fully consumed. A dry pool leaves the box **open** and says so: an SSCC is the box's identity rather
than an attachment, so unlike a label it cannot be deferred.

**A box closes without a printer.** It is numbered, reported, and its label goes to the queue, which
is visible on the hub and in the shift header. A dead printer must not stop a line, and the boxes are
already on the server; the physical label is a debt the operator can see and settle. The queue
belongs to the device rather than to a shift, so it survives leaving one and closing one, and
«Напечатать все» skips anything whose last attempt is `unknown` — a bulk retry there could put a
second label on a box the server has accepted. A print the app died inside is read as `unknown` at
startup, never resumed. Deferring an unknown outcome keeps it unknown, so it remains excluded
from bulk retries. The bulk sender also checks the current persisted state at the send boundary.
When a box also completes a production pallet, finish the box label and then tap
**Print pallet label**. Confirm when the pallet label comes out. Until confirmation,
a sent pallet label stays in the queue as an unknown outcome. Deferring releases
the print screen so the operator can continue working. The automatic end-of-shift
prompt waits for this shift's outstanding labels, including deferred ones.
If the final scan closes only a box, confirm that the box label came out.
Labels printed from the queue for the active shift also require confirmation.

A new explicit reprint of a completed box uses the current box assignment; retries of pending
labels retain their original destination until the operator chooses another printer.

`closedAt` is persisted on the box row and is the label's date source. A reprint the next morning
must carry the same «Дата производства» and «Годен до» as the first attempt, or one SSCC ends up on
two labels that disagree about expiry. Labels are re-rendered on every attempt rather than stored as
bytes, because «Другой принтер» may speak a different language at a different resolution.

`buildSscc` and the label's calendar arithmetic are pinned to `packages/domain` by a second fixture
set: `pnpm --filter @markiro/domain fixtures:box-labels` writes
`app/src/test/resources/box-label-fixtures.json`. Unlike the emitter fixtures, none of this is
allowed to differ — a check digit that disagrees is a number the receiver rejects, and an expiry a
day out is a claim about food the rest of the platform contradicts. The fixture records the timezone
it was generated in, because one case exercises the local-date path.

### Aggregation walk-through against the local API

1. In the cabinet the shift needs four things a validation shift does not: mode
   «агрегация», a box capacity, a box label template, and a GLN on the organisation
   profile or on a counterparty named as the SSCC issuer. The server refuses to start an
   aggregation shift without one (422 `ORG_GLN_MISSING` / `SSCC_ISSUER_GLN_MISSING`), and
   a shift that lost its GLN after starting warns on the card and the work screen. A full
   box whose close is refused accepts no further units: the strip says «КОРОБ ПОЛОН» and
   the reason stays in a banner until a close succeeds.
2. Enter the shift and send `boxCapacity` scans. The grid fills; the last unit closes the
   box, prints, and the screen clears itself after about a second.
3. What the stand-in printer captured should carry the bare 18-digit SSCC — the `(00)`
   identifier belongs to the emitter — and «Годен до» exactly one day short of the
   production date plus the shelf life.
4. Failure paths worth walking, because each is a different next step for the operator:
   remove the printer entirely (boxes still close, the queue fills, the hub says so);
   answer the status query with out-of-paper (nothing is sent); kill the app mid-print
   (`adb shell am force-stop app.markiro.handheld`) and reopen it — the box reads as
   unknown and «Напечатать все» skips it.
5. Exhausting the pool needs a small block: the box stays open and names the reason.
   Closing the shift with a non-empty queue must succeed, and the queue must still be
   there afterwards.

## Паллеты (складская сборка)

A warehouse pallet is built from boxes that were already closed earlier — in another
shift, by another terminal, or on a pallet since disassembled — by scanning their SSCC
labels, with no shift of its own. The hub tile «Паллеты» sits beside «Списание» and is
gated on `canBuildPallets`, the operator's own flag from `GET /station/pallet-bootstrap`
(products, per-operator permission, this device's extension-1 range and pallet label
templates). The tile is never hidden: without the right it carries the status «нет прав»
in the attention colour, and opening it lands on a full-screen refusal naming the flag
and where a manager grants it. A tile that vanishes teaches an operator that the terminal
is broken; one that says why teaches them whom to ask.

In Автоном, refresh the registry after changing counterparty SSCC settings.
For boxes belonging to one counterparty with custom numbering, the device uses
the pallet prefix and digit from the host registry. Mixed pallets use the site
range. The device requests a block on the first scan and can work offline
with the remaining numbers. An empty customer range leaves the pallet open.

The device decides everything offline against `box_registry`, a tenant-wide mirror that
is shared with write-off — the table itself is the same one the write-off screen has
always used (it was internally renamed from `writeoff_boxes`, but the sync cursor and
bootstrap meta keys keep their original `writeoff_*` names). Each row also carries
`localPalletId`, the device's own claim on a box, set on scan and cleared when the box
is removed or the registry refresh confirms the server accepted it elsewhere.

A scanned SSCC runs through eight checks, in order: pallet label (wrong scan target) →
box unknown to the registry → already on a closed pallet belonging to someone else
(a concrete foreign SSCC) → already on this pallet (idempotent, no error) → already on
another open pallet on this same device → already on an open pallet on another device
(no number to name yet) → product unknown to the bootstrap mirror → wrong product for
this pallet → accepted. The closed-foreign-pallet check deliberately runs before the
idempotent one: a settled cross-device conflict outranks a membership row this device
still holds only locally. Accepting a box snapshots its `bottleCount` and `productionDate`
into the membership row at scan time, so the label's quantity and shared production
date do not depend on registry rows a later delta or re-walk could drop.

The pallet closes automatically at the product's `palletBoxCapacity`, or earlier through
an explicit «Закрыть паллету досрочно» that names the current count. Closing burns a
serial from the device's corresponding pallet pool (extension 1 by default).
A pool that runs dry leaves the pallet open with the reason shown, and a missing
label template reads «Нет шаблона этикетки паллеты — задайте его в кабинете». Printer
selection reuses the shared `PrinterChoiceScreen`.

Any box can be taken off the open pallet with «Убрать с паллеты», whatever its sync
status. A pending row is simply deleted; a sent or accepted one is undone by a queued
`pallet_membership_removals` record that rides the next batch ahead of any
memberships, so the server clears `boxes.pallet_id` before a re-scan of the same box
lands. Taking off the last box deletes the open pallet on the device and, once the
removal is applied, on the server — no serial is burned and nothing is printed.
Storage is Room 19 (the removal queue).

When the server rejects a membership at sync (a race with another device), the screen
shows a conflict banner listing the rejected SSCCs and reasons, sectioned by pallet, with
«Принято» per section to acknowledge and dismiss it without discarding the rejection rows.
When the last box is taken off an open pallet the pallet itself disappears, and any
unacknowledged rejection notices for it go with it — the boxes those notices name were
never on the pallet in the first place. The notice is device-wide rather than tied to
the pallet currently open: a membership can
still be pending when its pallet is closed and its label printed, and that label states
the box count, so a rejection arriving afterwards leaves the paper on the stack
overstating it. A closed pallet's section therefore also offers «Перепечатать этикетку»,
which records a «Состав паллеты изменился» reprint exception before sending the
replacement label. A new pallet can be started while a conflict is still unacknowledged;
the line is never blocked. `pallet_closed` and `subscription_read_only` are both server
rejection reasons surfaced this way — the first because this device's own target pallet
had already been closed or disassembled on the server, the second because the tenant's
subscription is read-only and the server quarantined the record rather than applying it.

Disassembling a pallet (production or warehouse) has two routes into the same
scan-label → give-a-reason → `pallet_exceptions(disassemble)` flow: a shift-scoped one
from a shift's own exceptions hub, and a shift-less one reached from the pallets
screen's own app bar, for disassembling a warehouse pallet without opening any shift at
all.

Storage lives at Room database version 19. The migration renaming `writeoff_boxes` to
`box_registry` and adding the pallet tables guards against a table that is already
named `box_registry` (an idempotent upgrade path), and a device already sitting on the
in-between schema needs its app data cleared rather than a second in-place migration.

Sync folds pending `pallet_memberships` into the same batch-id signature as boxes,
pallets and label events, so the sync channel is pinned against memberships that would
otherwise join a batch after its id was already computed; the registry mirror refreshes
on entering the pallets screen and after every accepted batch.

## Релизная сборка и подпись

`assembleDebug` подписывается отладочным ключом и ставится где угодно. Релиз без
ключа собирается в `app-release-unsigned.apk`, который не установится никуда: это
намеренно, чтобы обычный чекаут не требовал секретов и не падал из-за их
отсутствия.

Ключ подписи — это удостоверение приложения для самого Android. Потеряв его,
обновить установленное приложение нельзя: каждый терминал придётся снести и
привязать заново, потеряв всё, что стоит у него в очереди. Поэтому ключ не лежит
в репозитории, не создаётся на машине разработчика и живёт только в секретах
защищённого окружения.

### Создать ключ (делается один раз владельцем)

    keytool -genkeypair -v -keystore markiro-handheld.jks -alias markiro-handheld \
      -keyalg RSA -keysize 4096 -validity 10000

`keytool` спросит пароль хранилища, пароль ключа и владельца сертификата.
Срок в 10 000 дней взят не из суеверия: Android отказывается ставить обновление,
подписанное просроченным ключом, а заменить ключ у установленного приложения
нельзя.

Файл и пароли после этого нужны только GitHub. Положите в секреты окружения
`handheld-release`:

| Секрет                              | Что это                                     |
| ----------------------------------- | ------------------------------------------- |
| `MARKIRO_HANDHELD_KEYSTORE_BASE64`  | `base64 -i markiro-handheld.jks` одной строкой |
| `MARKIRO_HANDHELD_STORE_PASSWORD`   | пароль хранилища                            |
| `MARKIRO_HANDHELD_KEY_ALIAS`        | `markiro-handheld`                          |
| `MARKIRO_HANDHELD_KEY_PASSWORD`     | пароль ключа                                |

Сам `.jks` держите в офлайн-хранилище, лучше в двух местах: секреты GitHub читать
обратно нельзя, и при утрате обеих копий все установленные терминалы придётся
переустанавливать с нуля.

### Собрать релиз

Workflow **Build handheld release**, только с `main` и только владельцем:
подтверждение `BUILD-HANDHELD-RELEASE` и `bump` — `patch`, `minor` или `major`.
Сама версия **вычисляется** из того, что сейчас раздаётся в канале: номер
`versionCode` всегда на единицу больше опубликованного, и его никто не печатает
руками. Печатаемый монотонный счётчик — это повтор, который ждёт своего часа, а
повтор терминал молча отвергает. Он прогоняет гейты, собирает подписанный APK, **доказывает**
подпись через `apksigner verify` (сборка без ключа успешна, но даёт
неустановимый файл — успех сборки сам по себе ничего не значит) и выкладывает
артефакт с sha256 и отпечатком сертификата в summary.

### Опубликовать в канал

Пошаговый порядок выпуска, откат и что делать при утрате ключа —
[docs/runbooks/handheld-release.md](../../docs/runbooks/handheld-release.md).

Раздача прямая, без магазина. Тот же workflow публикует артефакт, но **только
если попросить**: `publish` по умолчанию выключен, и прогон, который просто
собрал APK, ничего из того, что скачивают терминалы, не меняет.

Что нужно при `publish = true`: канал (`stable` или `beta`) и непустые заметки
по-русски — без них запуск отклоняется ещё до того, как ключ попадёт на раннер.

Постоянная ссылка на актуальный stable APK:
https://releases.markiro.app/handheld/download. Она обновляется автоматически
после публикации; режим `action=sync-download` того же workflow обновляет её для
уже опубликованной версии без пересборки.

Раскладка в Object Storage (бакет общий со станцией, префикс `handheld/`):

| ключ                                                        | изменяемость            |
| ----------------------------------------------------------- | ----------------------- |
| `handheld/<канал>/releases/<версия>/markiro-tsd-<версия>.apk` | неизменяемый            |
| `handheld/<канал>/releases/<версия>/manifest.json`            | неизменяемый            |
| `handheld/<канал>/latest.json`                                | указатель после проверки APK |

Порядок здесь — не деталь. Артефакт и его манифест сначала выкладываются и
**перечитываются по публичному URL** (успешный put ничего не говорит о том, что
получит устройство), и только потом двигается указатель канала. Указатель,
сдвинутый первым, отправил бы все терминалы в 404 на время загрузки — и навсегда,
если бы загрузка упала.

`versionCode`, который не вырос относительно опубликованного, отклоняется **до
первой записи**: иначе терминалы молча откажутся ставить обновление, а на стороне
публикации никто бы этого не заметил.

Откат — вернуть `latest.json` на предыдущий манифест. Старый APK никуда не делся:
для этого версии и лежат под неизменяемыми ключами.

### Локальная релизная сборка

Для проверки на своём устройстве ключ не нужен — подпишите отладочным:

    ./gradlew :app:assembleRelease
    apksigner sign --ks ~/.android/debug.keystore --ks-pass pass:android \
      --out /tmp/release-test.apk app/build/outputs/apk/release/app-release-unsigned.apk

Такой APK ставится и позволяет увидеть то, чего не видно в debug: адрес сервера
прибит, поле для его правки отсутствует, отладочные сканы выключены. В стор он,
разумеется, не годится.

## Scanner sources

Built-in vendor intent and the keyboard wedge, which is always live regardless of the setting —
a terminal that ships in HID mode has to be pairable by scanning before anyone can reach Settings.

Nobody names the vendor of the terminal in their hand. A scanner in intent mode broadcasts exactly
one action, so **every** profile is registered at once and the one that understands the extras
answers; `ScanDedup` collapses the same code arriving twice within 200 ms into one scan, because a
terminal left in both modes would otherwise report one trigger pull as two units.

| Profile | Action | Data extras |
| --- | --- | --- |
| Datalogic Intent Wedge | `com.datalogic.decodewedge.decode_action` | `…intentwedge.barcode_string` |
| Honeywell Data Intent | configured on the device (`app.markiro.handheld.SCAN`) | `data` |
| Zebra DataWedge | configured on the device (`app.markiro.handheld.SCAN`) | `com.symbol.datawedge.data_string` |
| Urovo ScanManager | `android.intent.ACTION_DECODE_DATA` | `barcode_string`, `barcode` (byte[] + `length`) |
| АТОЛ Smart, Mertech (XCheng) | `com.xcheng.scanner.action.BARCODE_DECODING_BROADCAST` | `EXTRA_BARCODE_DECODING_DATA` |
| АТОЛ Smart.Pro (HHT ScanWedge) | `com.hht.scanwedge` + category `DEFAULT` | `com.hht.datawedge.data_string` |
| Newland | `nlscan.action.SCANNER_RESULT` | `SCAN_BARCODE1` |
| Chainway | `com.scanner.broadcast` | `data`, `dataBytes` |

Two shapes are easy to get wrong and fail silently. An extra is not always a String — Urovo sends a
byte array padded to the decoder's buffer with the real length beside it — and a broadcast carrying a
category matches only a filter that declares it. Both drop the scan without a trace while the scanner
still beeps.

**Only Honeywell is confirmed on a terminal.** Everything else is vendor documentation and integrator
knowledge bases. That is why Settings → Сканер reports the action and extra keys of the last
broadcast received, matched or not, and why a custom profile (action + data key + optional symbology
key) can be typed there: almost every one of these services lets its action be renamed in its own
settings, so an unknown terminal costs a field edit rather than a release.

## Site-wide disassembly in Avtonom

In host mode, **Расформирование** on the hub scans any local box or pallet of
this site, including an office pallet or one built by another handheld. Select
a reason from the office directory, inspect the pack and confirm separately.
Production boxes/pallets require a closed shift; warehouse pallets require a
closed pallet. Taking a pallet apart preserves its boxes and their unit codes.
Taking a box apart frees its unit codes. The host creates a regular applied
DSG document; its author is the operator and handheld, and the office provides
the act/XML and stored files.

Looking up a pack requires a host connection. The confirmed request is persisted
before sending. After a timeout or process restart the screen offers **Проверить
результат**, reusing exactly the same request ID/body. It never reports success
from a local queue alone. Existing local/offline correction flows are unchanged.
A changed owner, credential generation, dataset or operator prevents replay;
check the result in the office and explicitly archive the retained evidence.
The original request and archives survive dataset replacement. An older host
without these routes asks for an update.

Software checks include real Room database reopen, lost response/retry,
credential/dataset changes, Compose at 360×640 dp and host API/office integration.
These do not establish physical scanner, printer or Windows acceptance.

## Compact navigation and printer templates

The sign-in screen does not display roster size or fetch timestamps. Refresh remains in the header. Login/PIN keys retain at least 48 dp targets and overflow scrolls rather than compressing the badge block. The hub uses compact operation rows; Settings stays in the header and tapping the operator opens the profile. Equipment, sound/vibration, display/language and device diagnostics are separate settings pages. Host-only and cloud-only operations keep their existing boundaries.

Settings → Printers and labels → a connected printer → Labels opens its profile. Choose Box or Pallet, select a cached template, review its dimensions and preview, then explicitly assign it. This also assigns the printer to that label purpose. The source/default option retains the shift/catalog template. Duplicate Data Matrix printing continues to replay its original format.

Host templates are received and refreshed through the existing reference feed, including purpose and product-group scope. Cloud alternatives are cached from shift bundles when entering shifts and remain product-bound. Refreshing while offline retains the cache; the cloud operator refresh does not download templates of shifts never entered. Unsupported layouts are not offered. Preview sample values and barcode placeholders never become production data.

Room version 23 adds the template catalogue, per-printer choices and immutable print-template snapshots. Box and pallet closure freezes the selected or source template in the same transaction. Changing settings, catalogue contents, or the physical recovery printer does not change a queued label's layout. The 22→23 migration freezes source templates for existing closed jobs without changing unknown/deferred states, credentials, printer profiles or assignments. A legacy missing template may acquire its original source later, never a new override. Dataset replacement clears template business data along with jobs while preserving printer profiles and purpose assignments.

Automated native renders are produced by `HandheldRedesignVisualTest` under ignored `app/build/redesign-visuals`. They are not Honeywell or physical-printer acceptance.

A definite pre-render template refusal is recoverable: correct the template choice and explicitly retry the failed label. A valid frozen layout or an unknown send result is never re-resolved through current settings. The frozen destination remains the original printer unless the operator explicitly chooses another one.
