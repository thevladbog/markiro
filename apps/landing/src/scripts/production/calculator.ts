import { $, all, dismiss, openDialog } from "./dialogs";
import { homeLocale } from "../../content/home-locale";
import { EXTRAS, SETUP, type Tariff } from "../../content/pricing";
import { SITE_CONTACTS } from "../../content/contacts";
import { quote } from "../../lib/landing-quote";
import { icons } from "../../components/autonom/production/icons";

const locale = document.documentElement.lang === "en" ? "en" : "ru";
const { t, en, tariffs: TARIFFS, findTariff, money } = homeLocale(locale);

type Estimate = ReturnType<typeof quote>;
const plantBody = t(
  "Прошу рассчитать тариф «Завод» с прямым обменом с «Честным знаком» и запуск на площадке.\nКоличество линий — ",
  "Please quote for the Plant plan with Chestny ZNAK integration and on-site setup.\nNumber of lines — ",
);
const inquiry = t(
  "Прошу уточнить, какие операции с «Честным знаком» поддерживает Маркиро Автоном.",
  "Which Chestny ZNAK operations does Markiro support for my product category?",
);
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
    ? t("Ваш расчёт", "Your estimate") +
      (estimate.extra
        ? t(" с ЧЗ", " with integration")
        : " · " + estimate.quantity + " " + placeLabel(estimate.quantity)) +
      " · " +
      money(estimate.annual) +
      t("/год", "/year")
    : "";
  button.textContent = changed ? t("Открыть расчёт", "View estimate") : p.action;
  if (changed) button.setAttribute("aria-describedby", status.id);
  else button.removeAttribute("aria-describedby");
}
let currentEstimate: Estimate | null;
function approvalState(done = false) {
  $("#approval span").hidden = done;
  $("#approvalDone").hidden = !done;
  $("#approved").textContent = done
    ? t(
        "Расчёт скопирован без ИНН и запроса счёта.",
        "Estimate copied without tax ID or invoice request.",
      )
    : "";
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
  const normal = t(
    "Отправьте письмо из своей почты или сохраните текст на потом.",
    "Send the email from your own account or save the text for later.",
  );
  const invalid = () =>
    !ask &&
    clean($<HTMLInputElement>("#inn")) !== "" &&
    !/^([0-9]{10}|[0-9]{12})$/.test(clean($<HTMLInputElement>("#inn")));
  const action =
    ask || plant
      ? t("Скопировать запрос", "Copy request")
      : t("Скопировать заявку", "Copy request");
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
    ? t("Операции ЧЗ для моей товарной группы", "Chestny ZNAK operations for my product category")
    : plant
      ? t("Расчёт тарифа «Завод»", "Plant plan estimate")
      : (quote?.subject ?? "");
  $("#draftLabel").textContent =
    ask || plant ? t("Текст запроса", "Enquiry") : t("Текст заявки", "Request");
  $("#requestTitle").textContent = ask
    ? t("Обмен с ЧЗ", "Chestny ZNAK integration")
    : plant
      ? t("Условия «Завода»", "Plant plan")
      : t("Черновик запроса", "Draft request");
  $("#requestIntro").textContent = ask
    ? t(
        "Укажите товар и нужную операцию. Мы уточним, что доступно для вашей группы.",
        "Tell us your product and the operation you need. We will check availability for your category.",
      )
    : plant
      ? t(
          "Укажите товарную группу и число линий, чтобы обсудить условия для площадки.",
          "Enter your product category and number of lines to discuss terms for your site.",
        )
      : quote
        ? "«" +
          plan.name +
          "» · " +
          (quote.more
            ? t("рабочих мест — ", "workstations — ") +
              quote.quantity +
              t(". Лицензия на год", ". Annual licence")
            : quote.extra
              ? t("лицензия и обмен с ЧЗ", "licence and integration")
              : t("лицензия на год", "annual licence")) +
          " — " +
          money(quote.annual) +
          ". " +
          (quote.once
            ? t("Запуск — ", "Setup — ") +
              money(quote.once) +
              quote.travel +
              t(" отдельно. ", " billed separately. ")
            : "") +
          t("Для запроса отправьте письмо.", "Send the email to request an invoice.")
        : "";
  $<HTMLButtonElement>("#copy").textContent = action;
  $("#identity").hidden = ask;
  $("#documentLabel").hidden = !ask && !plant;
  const label = $("#documentLabel").firstChild;
  if (label)
    label.nodeValue = plant
      ? t("Количество линий", "Number of lines")
      : t("Нужная операция или документ", "Operation or document");
  const op = $<HTMLInputElement>("#operation");
  op.inputMode = plant ? "numeric" : "text";
  op.placeholder = plant
    ? t("Например, 5", "For example, 5")
    : t("Например, ввод в оборот", "For example, commissioning");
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
    lineError.textContent = badLine
      ? t(
          "Укажите целое число от 1 или оставьте поле пустым.",
          "Enter a whole number above zero or leave this blank.",
        )
      : "";
    op.setAttribute("aria-invalid", String(badLine));
    problem.hidden = !invalid();
    problem.textContent = invalid()
      ? t("Введите 10 или 12 цифр или очистите поле.", "Enter 10 or 12 digits or leave this blank.")
      : "";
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
        ? t(
            "Четыре линии и шесть мест на «Цехе» — ",
            "Workshop with four lines and six seats costs ",
          ) +
          money(findTariff("workshop").priceFrom + EXTRAS.line) +
          t(
            " в год. Для индивидуальных условий оставьте запрос на «Завод».",
            " per year. Request a Plant quote for custom terms.",
          )
        : count === 1
          ? t(
              "Для одной линии можно сравнить «Старт» и «Линию». Запрос на «Завод» тоже можно отправить.",
              "Compare Start and Line for a single line. You can also request a Plant quote.",
            )
          : t(
              "Для двух или трёх линий подойдёт и «Цех». Запрос на «Завод» тоже можно отправить.",
              "Workshop also covers two or three lines. You can still request a Plant quote.",
            );
    const body = ask
      ? inquiry +
        t("\nТоварная группа — ", "\nProduct category — ") +
        product +
        t("\nОперация или документ — ", "\nOperation or document — ") +
        task
      : (plant ? plantBody + task : quote?.body) +
        t("\nИНН — ", "\nTax ID (INN) — ") +
        id +
        t("\nТоварная группа — ", "\nProduct category — ") +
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
      ? t("Проверьте количество линий.", "Check the number of lines.")
      : bad
        ? t("Исправьте ИНН или оставьте поле пустым.", "Correct the tax ID or leave it blank.")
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
        ask || plant
          ? t("Запрос скопирован", "Request copied")
          : t("Заявка скопирована", "Request copied");
      status.textContent = t(
        "Текст скопирован. Письмо ещё не отправлено.",
        "Copied. The email has not been sent yet.",
      );
    } catch {
      field.focus({ preventScroll: true });
      field.select();
      field.scrollIntoView({ block: "end", behavior: "instant" });
      $<HTMLButtonElement>("#copy").textContent = action;
      status.textContent = t(
        "Текст выделен. Скопируйте его вручную.",
        "Text selected. Copy it manually.",
      );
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
    savedSeats.set(
      "workshop",
      quote(findTariff("workshop"), false, selectedMode, count - 5, true, false, locale),
    );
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
  if (en) return n === 1 ? "seat" : "seats";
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
  $("#selected").textContent = en ? plan.name + " plan" : "Тариф «" + plan.name + "»";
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
        t("Ваш расчёт с ЧЗ — ", "Estimate with integration — ") +
        money(plan.priceFrom + EXTRAS.exchange);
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
      line || logo
        ? t("Сбросить выбор", "Reset options")
        : t("Вернуть ", "Restore ") + min + " " + placeLabel(min);
    $("#options summary span").textContent =
      plan.code === "line"
        ? t("Вторая линия и логотип", "Second line and logo")
        : t("Четвёртая линия с местом", "Fourth line with a seat");
    if (line || logo)
      $("#options summary span").textContent =
        (line
          ? t("Линия с местом", "Extra line with seat") + (logo ? t(" и логотип", " and logo") : "")
          : t("Логотип", "Logo")) + " ✓";
    $("#seatHint").textContent =
      (line
        ? (plan.code === "workshop"
            ? t("До 4 линий · 6 мест", "Up to 4 lines · 6 seats")
            : t("2 линии · 3 места", "2 lines · 3 seats")) + t(" с дополнением.", " with add-on.")
        : plan.features[0] + " · " + plan.features[1] + t(" в тарифе.", " included.")) +
      t(" Ещё место на той же линии — ", " Extra seat on the same line — ") +
      money(EXTRAS.seat) +
      t("/год.", "/year.");
    $("#lineTip").textContent = t(
      "Одно место входит в цену линии. Если вы его уже добавили, доплата за место исчезнет.",
      "One seat comes with the extra line. If you already added that seat, its separate charge will be removed.",
    );
    $("#separate span").textContent =
      plan.code === "workshop"
        ? t("Логотип на этикетках и бланках включён.", "Logo on labels and forms included.")
        : optional
          ? t("Больше мест — с «Линии».", "Extra seats are available from Line.")
          : logo
            ? t("Логотип учтён в расчёте.", "Logo included in estimate.")
            : t("Логотип в расчёт не входит.", "Logo excluded from estimate.");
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
    $("#seatError").textContent = bad
      ? t("Укажите целое число от ", "Enter a whole number of at least ") + minimum() + "."
      : "";
    approvalState();
    currentEstimate = null;
    $("#seatRestore").hidden = !custom || bad;
    if (!$("#seatRestore").hidden)
      $("#seatRestore span").textContent =
        t("Ваш расчёт · ", "Your estimate · ") + (more + min) + " " + placeLabel(more + min);
    $("#extraSeatsRow").hidden = bad || more <= Number(line);
    if (bad) {
      $("#next").textContent = $("#total").textContent = "—";
      $("#once").textContent = money(SETUP[selectedMode] ?? 0);
      invoice.textContent = t("Запросить счёт", "Request invoice");
      terms.textContent = t("Проверьте число рабочих мест.", "Check the number of workstations.");
      return;
    }
    const estimate = quote(
      plan,
      optional && toggle.checked,
      setup.selectedIndex,
      more,
      line,
      logo,
      locale,
    );
    if (flexible) savedSeats.set(plan.code, estimate);
    showSelection(plan, estimate);
    currentEstimate = estimate;
    $("#extraSeatsRow dt").textContent = t("Доп. места × ", "Extra seats × ") + estimate.seatCount;
    $("#seatCost").textContent = money(estimate.seatCost);
    $("#license").textContent = money(plan.priceFrom);
    $("#addonCost").textContent = estimate.extra ? money(estimate.extra) : t("Не подключён", "Off");
    $("#next").textContent = money(estimate.annual);
    $("#once").textContent = money(estimate.once);
    $("#once")
      .parentElement?.querySelector("dt")
      ?.replaceChildren(
        estimate.once
          ? t("Запуск отдельно", "Setup billed separately")
          : t("Запуск, разово", "One-time setup"),
      );
    $("#total").textContent = money(estimate.first) + estimate.travel;
    invoice.onclick = () => openRequest(plan, estimate);
    invoice.innerHTML =
      "<span>" +
      (estimate.extra
        ? t("Счёт за лицензию и обмен", "Licence + integration invoice")
        : t("Счёт за лицензию", "Licence invoice")) +
      " ·</span> <strong>" +
      money(estimate.annual) +
      "</strong>";
    terms.textContent =
      (estimate.extra
        ? t("Лицензия и ЧЗ", "Licence and integration")
        : line || logo
          ? estimate.lineText +
            " · " +
            estimate.quantity +
            " " +
            placeLabel(estimate.quantity) +
            (logo ? t(" · Логотип", " · Logo") : "")
          : more
            ? estimate.quantity + " " + placeLabel(estimate.quantity)
            : t("Лицензия на год", "Annual licence")) +
      (estimate.once
        ? estimate.travel
          ? t(" · Выезд и дорога отдельно", " · On-site setup and travel billed separately")
          : t(" · Запуск ", " · Setup ") +
            money(estimate.once) +
            t(" отдельно", " billed separately")
        : t(" · Запуск 0 ₽", " · Setup 0 RUB"));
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
    invoice.textContent = t("Обсудить с командой", "Contact us");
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
