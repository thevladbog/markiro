import { $, all, dismiss, openDialog } from "./dialogs";
import { findTariff, TARIFFS, EXTRAS, SETUP, money, type Tariff } from "../../content/pricing";
import { SITE_CONTACTS } from "../../content/contacts";
import { quote } from "../../lib/landing-quote";
import { icons } from "../../components/autonom/production/icons";

type Estimate = ReturnType<typeof quote>;
const plantBody =
  "Прошу рассчитать тариф «Завод» с прямым обменом с «Честным знаком» и запуск на площадке.\nКоличество линий — ";
const inquiry = "Прошу уточнить, какие операции с «Честным знаком» поддерживает Маркиро Автоном.";
let selectedMode = 0,
  lastOption = false;
const savedSeats = new Map<string, Estimate>();
function showSelection(p: Tariff, estimate: Estimate) {
  const card = $("#plan-" + p.code),
    status = $(".saved", card),
    button = $(".cta", card);
  const changed = estimate && (estimate.extra || estimate.more || estimate.logo);
  status.hidden = !changed;
  status.textContent = changed
    ? "Ваш расчёт" +
      (estimate.extra ? " с ЧЗ" : " · " + estimate.quantity + " " + placeLabel(estimate.quantity)) +
      " · " +
      money(estimate.annual) +
      "/год"
    : "";
  button.textContent = changed ? "Открыть расчёт" : p.action;
  if (changed) button.setAttribute("aria-describedby", status.id);
  else button.removeAttribute("aria-describedby");
}
let currentEstimate: Estimate | null;
function approvalState(done = false) {
  $("#approval span").hidden = done;
  $("#approvalDone").hidden = !done;
  $("#approved").textContent = done ? "Расчёт скопирован без ИНН и запроса счёта." : "";
}
const setting = $<HTMLSelectElement>("#setup"),
  request = $<HTMLDialogElement>("#request"),
  dialog = $<HTMLDialogElement>("#selection");
const modeButtons = Array.from(setting.options, (opt, i) => {
  const b = document.createElement("button");
  b.type = "button";
  const [mode, price] = opt.text.split(" · ");
  b.innerHTML = "<span>" + mode + "</span><strong>" + icons.tick + price + "</strong>";
  b.onclick = () => {
    setting.selectedIndex = i;
    setting.dispatchEvent(new Event("change"));
  };
  $("#launchModes").append(b);
  return b;
});
const clean = (s: HTMLInputElement) => s.value.trim().replace(/[\r\n]/g, " ");
function openRequest(plan?: Tariff, quote?: Estimate) {
  const ask = !plan,
    plant = plan?.code === "plant",
    mail = $<HTMLAnchorElement>("#email"),
    field = $<HTMLTextAreaElement>("#copyText"),
    status = $("#notice");
  const normal = "Отправьте письмо из своей почты или сохраните текст на потом.";
  const invalid = () =>
    !ask &&
    clean($<HTMLInputElement>("#inn")) !== "" &&
    !/^([0-9]{10}|[0-9]{12})$/.test(clean($<HTMLInputElement>("#inn")));
  const action = ask || plant ? "Скопировать запрос" : "Скопировать заявку";
  const invalidLine = () =>
    plant &&
    clean(op) !== "" &&
    (!/^[0-9]+$/.test(clean(op)) ||
      Number(clean(op)) < 1 ||
      !Number.isSafeInteger(Number(clean(op))));
  request.onclose = () => {
    if (invalid()) $<HTMLInputElement>("#inn").value = "";
    if (invalidLine()) {
      op.value = "";
      op.dataset.lines = "";
    }
  };
  if (plan && !plant && !quote) throw new Error("Missing licence estimate");
  const subject = ask
    ? "Операции ЧЗ для моей товарной группы"
    : plant
      ? "Расчёт тарифа «Завод»"
      : (quote?.subject ?? "");
  $("#draftLabel").textContent = ask || plant ? "Текст запроса" : "Текст заявки";
  $("#requestTitle").textContent = ask
    ? "Обмен с ЧЗ"
    : plant
      ? "Условия «Завода»"
      : "Черновик запроса";
  $("#requestIntro").textContent = ask
    ? "Укажите товар и нужную операцию. Мы уточним, что доступно для вашей группы."
    : plant
      ? "Укажите товарную группу и число линий, чтобы обсудить условия для площадки."
      : quote
        ? "«" +
          plan.name +
          "» · " +
          (quote.more
            ? "рабочих мест — " + quote.quantity + ". Лицензия на год"
            : quote.extra
              ? "лицензия и обмен с ЧЗ"
              : "лицензия на год") +
          " — " +
          money(quote.annual) +
          ". " +
          (quote.once ? "Запуск — " + money(quote.once) + quote.travel + " отдельно. " : "") +
          "Для запроса отправьте письмо."
        : "";
  $<HTMLButtonElement>("#copy").textContent = action;
  $("#identity").hidden = ask;
  $("#documentLabel").hidden = !ask && !plant;
  const label = $("#documentLabel").firstChild;
  if (label) label.nodeValue = plant ? "Количество линий" : "Нужная операция или документ";
  const op = $<HTMLInputElement>("#operation");
  op.inputMode = plant ? "numeric" : "text";
  op.placeholder = plant ? "Например, 5" : "Например, ввод в оборот";
  op.value = plant ? op.dataset.lines || "" : op.dataset.operation || "";
  $("#returnCalc").hidden = ask;
  $<HTMLAnchorElement>("#siteForm").hidden = !quote?.form;
  $<HTMLAnchorElement>("#siteForm").href = quote?.form || "";
  function fitDraft() {
    field.style.height = "auto";
    field.style.height = Math.min(field.scrollHeight + 3, 271) + "px";
  }
  function update() {
    const product = clean($<HTMLInputElement>("#category")),
      id = invalid() ? "" : clean($<HTMLInputElement>("#inn")),
      task = invalidLine() ? "" : clean(op);
    const badLine = invalidLine(),
      bad = invalid() || badLine,
      problem = $("#innError");
    const lineError = $("#lineError");
    lineError.hidden = !badLine;
    lineError.textContent = badLine ? "Укажите целое число от 1 или оставьте поле пустым." : "";
    op.setAttribute("aria-invalid", String(badLine));
    problem.hidden = !invalid();
    problem.textContent = invalid() ? "Введите 10 или 12 цифр или очистите поле." : "";
    $<HTMLInputElement>("#inn").setAttribute("aria-invalid", String(invalid()));
    $<HTMLButtonElement>("#copy").disabled = bad;
    $<HTMLButtonElement>("#copy").textContent = action;
    mail.setAttribute("aria-disabled", String(bad));
    op.dataset[plant ? "lines" : "operation"] = task;
    const hint = $("#lineHint"),
      count = Number(task);
    $("#fourLines").hidden = !(plant && count === 4);
    hint.hidden = !(plant && Number.isInteger(count) && count >= 1 && count <= 4);
    hint.textContent = hint.hidden
      ? ""
      : count === 4
        ? "Четыре линии и шесть мест на «Цехе» — " +
          money(findTariff("workshop").priceFrom + EXTRAS.line) +
          " в год. Для индивидуальных условий оставьте запрос на «Завод»."
        : count === 1
          ? "Для одной линии можно сравнить «Старт» и «Линию». Запрос на «Завод» тоже можно отправить."
          : "Для двух или трёх линий подойдёт и «Цех». Запрос на «Завод» тоже можно отправить.";
    const body = ask
      ? inquiry + "\nТоварная группа — " + product + "\nОперация или документ — " + task
      : (plant ? plantBody + task : quote?.body) +
        "\nИНН — " +
        id +
        "\nТоварная группа — " +
        product;
    field.value = body;
    if (request.open) fitDraft();
    if (bad) mail.removeAttribute("href");
    else
      mail.href =
        "mailto:" +
        SITE_CONTACTS.email +
        "?subject=" +
        encodeURIComponent(subject) +
        "&body=" +
        encodeURIComponent(body);
    status.textContent = badLine
      ? "Проверьте количество линий."
      : bad
        ? "Исправьте ИНН или оставьте поле пустым."
        : normal;
    if (request.open && (badLine || !hint.hidden) && document.activeElement === op) {
      const area = $(".requestBody", request);
      const overlap =
        (badLine ? lineError : count === 4 ? $("#fourLines") : hint).getBoundingClientRect()
          .bottom - area.getBoundingClientRect().bottom;
      if (overlap > 0) area.scrollTop += overlap + 8;
    }
  }
  for (const input of all<HTMLInputElement>("#request input")) input.oninput = update;
  field.onfocus = () => field.scrollIntoView({ block: "center", behavior: "instant" });
  $<HTMLButtonElement>("#copy").onclick = async () => {
    if (invalid() || invalidLine()) return;
    const copy = field.value;
    try {
      await navigator.clipboard.writeText(copy);
      if (!request.open || field.value !== copy || invalid() || invalidLine()) return;
      $<HTMLButtonElement>("#copy").textContent =
        ask || plant ? "Запрос скопирован" : "Заявка скопирована";
      status.textContent = "Текст скопирован. Письмо ещё не отправлено.";
    } catch {
      field.focus({ preventScroll: true });
      field.select();
      field.scrollIntoView({ block: "end", behavior: "instant" });
      $<HTMLButtonElement>("#copy").textContent = action;
      status.textContent = "Текст выделен. Скопируйте его вручную.";
    }
  };
  $("#returnCalc").onclick = () => dismiss(request);
  $("#seeDraft").onclick = () => {
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center", behavior: "instant" });
  };
  update();
  openDialog(request);
  fitDraft();
  $(".requestBody", request).scrollTop = 0;
}
$("#fourLines").onclick = () =>
  dismiss(request, () => {
    const existing = savedSeats.get("workshop");
    const count = Math.max(6, existing?.quantity || 0);
    savedSeats.set("workshop", quote(findTariff("workshop"), false, selectedMode, count - 5, true));
    select(findTariff("workshop"));
    $<HTMLDetailsElement>("#options").open = true;
    $("#selected").tabIndex = -1;
    $("#selected").focus();
  });
$("#startExchange").onclick = () => select(findTariff("start"), true);
$("#askFooter").onclick = $("#askProduct").onclick = $("#checkGroup").onclick = () => openRequest();
function overflowHint() {
  const el = $("#selection .details");
  dialog.classList.toggle("more", el.scrollHeight > el.clientHeight + el.scrollTop + 2);
}
$("#selection .details").addEventListener("scroll", overflowHint);
new ResizeObserver(overflowHint).observe($("#selection .details"));
const placesRU = new Intl.PluralRules("ru");
const placeLabel = (n: number) => {
  const form = placesRU.select(n);
  return form === "one" ? "место" : form === "few" ? "места" : "мест";
};
function select(plan: Tariff, withChz = lastOption) {
  const restored = $("#restored");
  const paid = plan.pricePerYear !== null,
    optional = plan.code === "start";
  const toggle = $<HTMLInputElement>("#chzOption"),
    setup = $<HTMLSelectElement>("#setup"),
    invoice = $<HTMLButtonElement>("#invoice"),
    terms = $("#terms");
  $("#selected").textContent = "Тариф «" + plan.name + "»";
  const flexible = paid && !optional,
    seats = $<HTMLInputElement>("#seats"),
    min = plan.baseSeats;
  $("#offer").hidden = flexible;
  $("#offer").textContent = plan.offer;
  $("#places").hidden = !flexible;
  $("#extraSeatsRow").hidden = true;

  const saved = savedSeats.get(plan.code),
    newLine = $<HTMLInputElement>("#newLine"),
    brand = $<HTMLInputElement>("#brand");
  const minimum = () => min + Number(newLine.checked);
  seats.value = String(saved?.quantity ?? min);
  newLine.checked = !!saved?.line;
  brand.checked = !!saved?.logo;
  $("#branding").hidden = plan.code !== "line";
  $<HTMLDetailsElement>("#options").open = false;
  newLine.onchange = () => {
    if (newLine.checked && seats.valueAsNumber === min) seats.value = String(min + 1);
    recalc();
  };
  brand.onchange = recalc;
  $("#seatRestore").hidden = true;

  $("#seatBase").onclick = () => {
    newLine.checked = brand.checked = false;
    $<HTMLDetailsElement>("#options").open = false;
    seats.value = String(min);
    recalc();
    seats.focus();
  };
  $("#seatError").textContent = "";
  invoice.disabled = $<HTMLButtonElement>("#approval").disabled = false;
  function step(n: number) {
    seats.value = String(
      Math.max(
        minimum(),
        (Number.isSafeInteger(seats.valueAsNumber) ? seats.valueAsNumber : min) + n,
      ),
    );
    recalc();
  }
  $<HTMLButtonElement>("#minus").onclick = () => step(-1);
  $<HTMLButtonElement>("#plus").onclick = () => step(1);
  seats.oninput = flexible ? recalc : null;
  $("#calculator").hidden =
    terms.hidden =
    $("#totals").hidden =
    $<HTMLButtonElement>("#approval").hidden =
      !paid;
  currentEstimate = null;
  approvalState();
  $("#optional").hidden = $("#extra").hidden = !optional;
  $("#included").hidden = optional;
  $<HTMLAnchorElement>("#try").href = "/skachat/" + (paid ? "?tariff=" + plan.code : "");
  setup.selectedIndex = selectedMode;
  toggle.checked = optional && withChz;
  $("#separate").hidden = !paid;

  function recalc() {
    selectedMode = setup.selectedIndex;
    if (optional) lastOption = toggle.checked;
    restored.hidden = !(optional && lastOption);
    if (!restored.hidden)
      $("#restored span").textContent =
        "Ваш расчёт с ЧЗ — " + money(plan.priceFrom + EXTRAS.exchange);
    $("#base").onclick = () => {
      toggle.checked = false;
      recalc();
      toggle.focus();
    };
    modeButtons.forEach((b, j) => b.setAttribute("aria-pressed", String(j === selectedMode)));
    const more = flexible ? seats.valueAsNumber - min : 0;
    seats.min = String(minimum());
    const line = newLine.checked,
      logo = brand.checked,
      custom = flexible && (more || logo || line);
    $("#seatBase").textContent =
      line || logo ? "Сбросить выбор" : "Вернуть " + min + " " + placeLabel(min);
    $("#options summary span").textContent =
      plan.code === "line" ? "Вторая линия и логотип" : "Четвёртая линия с местом";
    if (line || logo)
      $("#options summary span").textContent =
        (line ? "Линия с местом" + (logo ? " и логотип" : "") : "Логотип") + " ✓";
    $("#seatHint").textContent =
      (line
        ? (plan.code === "workshop" ? "До 4 линий · 6 мест" : "2 линии · 3 места") +
          " с дополнением."
        : plan.features[0] + " · " + plan.features[1] + " в тарифе.") +
      " Ещё место на той же линии — " +
      money(EXTRAS.seat) +
      "/год.";
    $("#lineTip").textContent =
      "Одно место входит в цену линии. Если вы его уже добавили, доплата за место исчезнет.";
    $("#separate span").textContent =
      plan.code === "workshop"
        ? "Логотип на этикетках и бланках включён."
        : optional
          ? "Больше мест — с «Линии»."
          : logo
            ? "Логотип учтён в расчёте."
            : "Логотип в расчёт не входит.";
    $("#newLineRow").hidden = !line;
    $("#logoRow").hidden = !logo;
    const bad =
      flexible &&
      (!seats.validity.valid ||
        !Number.isSafeInteger(more) ||
        !Number.isSafeInteger(
          plan.priceFrom + EXTRAS.seat * more + EXTRAS.line - EXTRAS.seat + EXTRAS.logo + SETUP[2],
        ));
    $<HTMLButtonElement>("#minus").disabled = bad || seats.valueAsNumber <= minimum();
    seats.setAttribute("aria-invalid", String(bad));
    invoice.disabled = $<HTMLButtonElement>("#approval").disabled = bad;
    $("#seatError").textContent = bad ? "Укажите целое число от " + minimum() + "." : "";
    approvalState();
    currentEstimate = null;
    $("#seatRestore").hidden = !custom || bad;
    if (!$("#seatRestore").hidden)
      $("#seatRestore span").textContent =
        "Ваш расчёт · " + (more + min) + " " + placeLabel(more + min);
    $("#extraSeatsRow").hidden = bad || more <= Number(line);
    if (bad) {
      $("#next").textContent = $("#total").textContent = "—";
      $("#once").textContent = money(SETUP[selectedMode] ?? 0);
      invoice.textContent = "Запросить счёт";
      terms.textContent = "Проверьте число рабочих мест.";
      return;
    }
    const estimate = quote(plan, optional && toggle.checked, setup.selectedIndex, more, line, logo);
    if (flexible) savedSeats.set(plan.code, estimate);
    showSelection(plan, estimate);
    currentEstimate = estimate;
    $("#extraSeatsRow dt").textContent = "Доп. места × " + estimate.seatCount;
    $("#seatCost").textContent = money(estimate.seatCost);
    $("#license").textContent = money(plan.priceFrom);
    $("#addonCost").textContent = estimate.extra ? money(estimate.extra) : "Не подключён";
    $("#next").textContent = money(estimate.annual);
    $("#once").textContent = money(estimate.once);
    $("#once")
      .parentElement?.querySelector("dt")
      ?.replaceChildren(estimate.once ? "Запуск отдельно" : "Запуск, разово");
    $("#total").textContent = money(estimate.first) + estimate.travel;
    invoice.onclick = () => openRequest(plan, estimate);
    invoice.innerHTML =
      "<span>" +
      (estimate.extra ? "Счёт за лицензию и обмен" : "Счёт за лицензию") +
      " ·</span> <strong>" +
      money(estimate.annual) +
      "</strong>";
    terms.textContent =
      (estimate.extra
        ? "Лицензия и ЧЗ"
        : line || logo
          ? estimate.lineText +
            " · " +
            estimate.quantity +
            " " +
            placeLabel(estimate.quantity) +
            (logo ? " · Логотип" : "")
          : more
            ? estimate.quantity + " " + placeLabel(estimate.quantity)
            : "Лицензия на год") +
      (estimate.once
        ? estimate.travel
          ? " · Выезд и дорога отдельно"
          : " · Запуск " + money(estimate.once) + " отдельно"
        : " · Запуск 0 ₽");
    $<HTMLButtonElement>("#approval").onclick = async () => {
      try {
        await navigator.clipboard.writeText(estimate.neutral);
        if (estimate === currentEstimate) approvalState(true);
      } catch {
        if (estimate !== currentEstimate || !dialog.open) return;
        const f = $<HTMLTextAreaElement>("#neutral");
        f.value = estimate.neutral;
        openDialog($<HTMLDialogElement>("#agree"));
        f.focus();
        f.select();
      }
    };
    requestAnimationFrame(overflowHint);
  }
  setup.onchange = toggle.onchange = paid ? recalc : null;
  if (paid) recalc();
  else {
    restored.hidden = true;
    invoice.textContent = "Обсудить с командой";
    invoice.onclick = () => openRequest(plan);
  }
  openDialog(dialog);
  $(".details").scrollTop = 0;
  overflowHint();
}

for (const plan of TARIFFS) {
  const card = $("#plan-" + plan.code);
  if (plan.code === "start") $(".withChz", card).onclick = () => select(plan, true);
  $(".cta", card).onclick = () => select(plan);
}
$(".production").classList.add("calculator-ready");

// Incoming links from the pricing page carry the selected option, never private fields.
if (location.hash === "#startExchange") select(findTariff("start"), true);
