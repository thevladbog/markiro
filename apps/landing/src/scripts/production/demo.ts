import { $, all, dismiss, openDialog, dialogState } from "./dialogs";
import {
  asset,
  geometry,
  focus,
  demoContent,
  type DemoScreen,
} from "../../components/autonom/production/screens";
import { translate } from "../../content/home-locale";
import { icons } from "../../components/autonom/production/icons";

const locale = document.documentElement.lang === "en" ? "en" : "ru";
const t = translate(locale);
const { steps, tasks, workplaces, shift, exchange, proofs, cider, office } = demoContent(locale);
const zoomLimit: Record<string, number> = {
  "chz-documents": 4.56,
  closed: 2.86,
  "chz-receipt": 3.04,
  "print-labels": 4.05,
  "production-document": 3.41,
};
const panel = $(".panel"),
  scale = $("#scale");
let current: { key: string; img: string; item: DemoScreen; part?: number };
let origin: HTMLElement | null = null;
const viewer = $<HTMLDialogElement>("#viewer");

const parts = $("#parts"),
  peer = $("#peer");

function stationView(index: number) {
  const { item } = current,
    milk = item.img === "dark";
  current.part = index;
  all("#parts button").forEach((el, i) => el.setAttribute("aria-pressed", String(i === index)));
  if (!index) {
    panel.replaceChildren(device(item, true));
    resizeView(false);
    return;
  }
  const [x, y, w, h]: [number, number, number, number] =
    index === 1 ? [12, milk ? 249 : 245, 751, milk ? 467 : 363] : [775, milk ? 249 : 245, 653, 471];
  const cut = document.createElement("button");
  cut.className = "detailCrop";
  cut.setAttribute(
    "aria-label",
    (index === 1
      ? t("Открытый короб", "Open case")
      : t("Последний скан принят", "Last scan accepted")) +
      t(". Показать весь экран", ". View full screen"),
  );
  const img = document.createElement("img");
  img.alt = "";
  img.src = asset(item.img);
  cut.style.width =
    Math.floor(Math.min(panel.clientWidth, ((panel.clientHeight - 1) * w) / h, 1130)) + "px";
  cut.style.aspectRatio = w + "/" + h;
  Object.assign(img.style, {
    width: 144000 / w + "%",
    left: (-100 * x) / w + "%",
    top: (-100 * y) / h + "%",
  });
  cut.append(img);
  cut.onclick = () => {
    $("#parts button").click();
    $("#parts button").focus();
  };
  panel.replaceChildren(cut);
  panel.scrollTo(0, 0);
}
all("#parts button").forEach((b, i) => (b.onclick = () => stationView(i)));
function handheldPart(index: number) {
  current.part = index;
  all("#handParts button").forEach((el, i) => el.setAttribute("aria-pressed", String(i === index)));
  if (!index) {
    panel.replaceChildren(device(shift, true));
    fitTerminal();
    return;
  }
  const [x, y, w, h]: [number, number, number, number] =
    index === 1 ? [32, 142, 296, 344] : [7, 512, 346, 271];
  const cut = document.createElement("button");
  cut.className = "detailCrop";
  cut.setAttribute(
    "aria-label",
    (index === 1
      ? t("Короб. 11 из 16 бутылок.", "Case. 11 of 16 bottles.")
      : t("Журнал сканирований. Один дубль.", "Scan log. One duplicate.")) +
      t(" Показать весь экран", " View full screen"),
  );
  const img = document.createElement("img");
  img.alt = "";
  img.src = asset(shift.img);
  cut.style.width =
    Math.floor(Math.min(panel.clientWidth, ((panel.clientHeight - 2) * w) / h, 620)) + "px";
  cut.style.aspectRatio = w + "/" + h;
  Object.assign(img.style, {
    width: 36000 / w + "%",
    left: (-100 * x) / w + "%",
    top: (-100 * y) / h + "%",
  });
  cut.append(img);
  cut.onclick = () => {
    $("#handParts button").click();
    $("#handParts button").focus();
  };
  panel.replaceChildren(cut);
  panel.scrollTo(0, 0);
}
all("#handParts button").forEach((b, i) => (b.onclick = () => handheldPart(i)));
all("#peer button").forEach(
  (b, i) =>
    (b.onclick = () => {
      if (b.getAttribute("aria-pressed") !== "true") openViewer(i ? shift : cider);
      b.focus({ preventScroll: true });
    }),
);
$("#fromTsd").onclick = () => {
  origin = null;
  dismiss(viewer, () => {
    showPallet(true);
    chooseStep(0, true);
  });
};
function openViewer(item: DemoScreen) {
  const { device: key, img, title, alt } = item,
    station = key === "monitor";
  $("#caption").textContent =
    img === "chz-documents" ? t("Ответ ЧЗ по документу", "Chestny ZNAK response") : title;
  $("#record").hidden = $("#viewerCost").hidden = img !== "chz-documents";
  $("#viewer p").textContent =
    img === "chz-documents"
      ? (origin?.matches('a[href="#status"]') && !(officeOverview && origin.matches(".demoNext"))
          ? t("Демосмена · 3 из 3", "Demo shift · 3 of 3")
          : t("Демоданные", "Demo data")) + " · NOV01-001"
      : img === "production-document"
        ? t("Тестовый контур. ", "Test environment. ") + alt
        : alt +
          (img.endsWith("-demo")
            ? t(" Модель на демоданных.", " Example with demo data.")
            : t(" Демонстрационные данные.", " Demo data."));
  viewer.classList.toggle("compareHandheld", img === shift.img);
  current = { key, img, item };
  scale.hidden = station || key.startsWith("tsd");
  parts.hidden = !station;
  const hand = img === shift.img;
  peer.hidden = img !== "cider" && !hand;
  all("#peer button").forEach((b, i) =>
    b.setAttribute("aria-pressed", String(Boolean(i) === hand)),
  );
  $("#fromTsd").hidden = $("#handParts").hidden = !hand;
  if (!station && !hand && img !== "chz-documents") panel.replaceChildren(device(item, true));
  if (!viewer.open) openDialog(viewer);
  panel.scrollTo(0, 0);
  if (station) stationView(0);
  else if (hand) handheldPart(0);
  else if (img === "chz-documents") evidence(origin?.matches('a[href="#status"]') ? 2 : 0);
  else if (key.startsWith("tsd")) fitTerminal();
  else if (!scale.hidden) resizeView(false);
}
function fitTerminal() {
  const frame = $(".device", panel),
    unit = geometry(current.key);
  const fit = Math.floor(Math.min(panel.clientWidth, ((panel.clientHeight - 2) * unit.w) / unit.h));
  frame.style.width = fit + "px";
}
function evidence(i: number) {
  const item = proofs[i];
  if (!item) return;
  all("#proof button").forEach((el, j) => el.setAttribute("aria-pressed", String(i === j)));
  current = { key: item.device, img: item.img, item };
  panel.replaceChildren(device(item, true));
  resizeView(false);
}
proofs.forEach(({ tab }, i) => {
  const b = document.createElement("button");
  b.textContent = tab;
  b.setAttribute("aria-controls", "screen");
  b.onclick = () => evidence(i);
  $("#proof").append(b);
});
viewer.addEventListener("close", () => {
  if (origin?.isConnected) origin.focus({ preventScroll: true });
  origin = null;
});
function resizeView(detail: boolean) {
  const { key, img } = current,
    frame = $(".device", panel),
    { w, h } = geometry(key);
  frame.classList.toggle("zoomed", detail);
  const [x, y, ideal] = focus[img] ?? [0.5, 0.5, 1200];
  const fit = Math.floor(Math.min(panel.clientWidth, ((panel.clientHeight - 1) * w) / h));
  frame.style.width =
    (detail
      ? Math.max(
          Math.min(ideal, panel.clientWidth * (zoomLimit[img] ?? 6.2)),
          Math.min(panel.clientWidth * 1.35, 1900),
        )
      : fit) + "px";
  scale.textContent = detail ? t("Весь экран", "Full screen") : t("Крупнее", "Zoom in");
  frame.setAttribute("aria-pressed", String(detail));
  frame.setAttribute(
    "aria-label",
    detail
      ? t("Уменьшить снимок до размера окна", "Fit screenshot to window")
      : t("Увеличить снимок устройства", "Enlarge device screenshot"),
  );
  const area = panel.getBoundingClientRect(),
    display = $(".display", frame).getBoundingClientRect();
  panel.scrollTo(
    detail ? panel.scrollLeft + display.x - area.x + display.width * x - panel.clientWidth / 2 : 0,
    detail ? panel.scrollTop + display.y - area.y + display.height * y - panel.clientHeight / 2 : 0,
  );
}
scale.onclick = () => resizeView(!$(".device", panel).classList.contains("zoomed"));
window.addEventListener("resize", () => {
  if (!viewer.open) return;
  if (!parts.hidden) stationView(current.part ?? 0);
  else if (current.img === shift.img) handheldPart(current.part || 0);
  else if (current.key.startsWith("tsd")) fitTerminal();
  else if (!scale.hidden) resizeView($(".device", panel).classList.contains("zoomed"));
});
function bindScreen(button: HTMLElement, item: DemoScreen) {
  button.onclick = () => {
    const active = document.activeElement;
    origin ??= active instanceof HTMLElement && active.matches("button,a") ? active : button;
    openViewer(item);
  };
}
function device(item: DemoScreen, zoom = false) {
  const { device: key, img, alt, title } = item;
  const { w, h, width, height, style } = geometry(key);
  const d = document.createElement(zoom ? "div" : "button");
  d.className = "device " + key + (img === "cider" ? " cider" : "");
  d.style.aspectRatio = w + "/" + h;
  if (zoom && !key.startsWith("tsd")) {
    d.tabIndex = 0;
    d.setAttribute("role", "button");
    d.setAttribute("aria-label", t("Изменить масштаб", "Change zoom"));
    d.setAttribute("aria-pressed", "false");
    d.onclick = () => {
      if (key === "monitor") {
        stationView(1);
        $("#parts button:nth-child(2)").focus();
      } else scale.click();
    };
    d.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        d.click();
      }
    };
  }
  if (!zoom) {
    d.setAttribute("aria-label", t("Увеличить ", "Enlarge ") + title);
    d.setAttribute("aria-description", alt);
    d.setAttribute("aria-haspopup", "dialog");
    bindScreen(d, item);
  }
  const shell = new Image(w, h);
  shell.className = "case";
  shell.alt = "";
  shell.src = asset(key);
  const display = document.createElement("span");
  display.className = "display";
  display.style.cssText = style;
  if (img.endsWith("-demo")) {
    display.append($<HTMLTemplateElement>("#" + img).content.cloneNode(true));
  } else {
    const screen = new Image(width, height);
    screen.src = asset(img);
    screen.alt = alt;
    display.append(screen);
  }
  if (img === "chz-documents" && zoom) {
    const marker = document.createElement("span");
    marker.className = "rowMarker";
    display.append(marker);
  }
  d.append(shell, display);
  return d;
}
for (const item of [cider, shift, office, exchange[2]]) {
  for (const el of all('[data-screen="' + item.img + '"]')) bindScreen(el, item);
}
$("#viewerCost").onclick = (e) => {
  e.preventDefault();
  origin = null;
  dismiss(viewer, () => {
    const target = $("#prices");
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    if (location.hash !== "#prices") history.pushState(null, "", "#prices");
    target.scrollIntoView({ block: "start" });
  });
};
const mark = '<span class="mark" aria-hidden="true">' + icons.tick + "</span>";
all(".modes button").forEach((b) => b.insertAdjacentHTML("afterbegin", mark));
function tsd(i: number) {
  const step = steps[i];
  if (!step) throw new Error("Unknown step");
  return {
    device: i === 2 ? "tsd-long" : "tsd",
    img: step.id,
    title: t("ТСД · ", "Handheld · ") + step.title,
    alt: step.alt,
  };
}
const workViews = ["pc", "tsd", "together"];

$("#enlargePC").onclick = () => $("#deskView button").click();
$("#enlargeTSD").onclick = () => $("#handView button").click();
function setWorkplace(key?: string) {
  if (key !== "pc" && key !== "tsd" && key !== "together") return;
  const item = workplaces[key];
  $("#instruments").dataset.view = key;
  all(".modes button").forEach((button) =>
    button.setAttribute("aria-pressed", String(button.dataset.role === key)),
  );
  $("#deskView").hidden = $("#enlargePC").hidden = key === "tsd";
  $("#handView").hidden = $("#enlargeTSD").hidden = key === "pc";
  $("#tallyTitle").textContent = item.unit;
  $("#tally").textContent = item.total;
  if (key === "together") {
    const plan = document.createElement("span");
    plan.textContent = t(" из 6 000", " of 6,000");
    $("#tally").append(plan);
  }
  $("#tallyNote").textContent = item.info;
  $("#roleInfo h3").textContent = item.title;
  $("#roleInfo p").textContent = item.body;
  $(".network span").textContent = item.note;
  $("#setupGuide").hidden = key !== "tsd";
}
all(".modes button").forEach(
  (button) =>
    (button.onclick = () => {
      const role = button.dataset.role;
      if ($("#instruments").dataset.view !== role) {
        history.replaceState(null, "", role === "together" ? "#workplaces" : "#" + role);
        setWorkplace(role);
      }
    }),
);
setWorkplace("together");
const depot = $("#depot");
const scanNote = document.createElement("p");
scanNote.className = "scanNote";
depot.append(scanNote);
function focusInstruction(el: HTMLElement, end = el) {
  el.focus({ preventScroll: true });
  const start = el.getBoundingClientRect().top,
    bottom = end.getBoundingClientRect().bottom;
  const screen = $(".scene").getBoundingClientRect();
  const to = Math.max(Math.min(screen.top, start) - 12, bottom - window.innerHeight + 18);
  window.scrollBy({ top: Math.min(start - 12, to), behavior: "instant" });
}
function chooseStep(i: number, move = false) {
  const error = i === 1;
  depot.classList.toggle("scanning", error);
  scanNote.textContent = error
    ? t("Демопалета · 1 из 3", "Demo pallet · 1 of 3")
    : t("Примеры на разных палетах", "Examples from different pallets");
  $("#fixScan").hidden = !error;
  for (const id of ["correctResult", "printDemo", "printResult", "resetDemo"])
    $("#" + id).hidden = true;
  all(".step").forEach((el, j) => {
    el.setAttribute("aria-pressed", String(j === i));
    el.hidden = error && j !== 1;
  });
  $("#terminal").replaceChildren(device(tsd(i)));
  const step = all(".step")[i];
  if (move && step) focusInstruction(step, error ? $("#fixScan") : step);
}
steps.forEach(({ title, body }, i) => {
  const b = document.createElement("button");
  b.className = "step";
  b.setAttribute("aria-controls", "terminal");
  b.innerHTML =
    "<strong>" + title + mark + "</strong>" + '<span class="step-copy">' + body + "</span>";
  b.onclick = () => chooseStep(i, true);
  depot.append(b);
});

all(".step")[1]?.insertAdjacentHTML(
  "afterend",
  "<button class='anchor' id='fixScan'>" +
    t("Показать верный скан ", "Show the correct scan ") +
    icons.arrow +
    "</button>" +
    "<div class='state' id='correctResult' tabindex='-1' role='status' hidden><strong>" +
    t("Короб …54 принят", "Case …54 accepted") +
    "</strong>" +
    t(
      "Теперь на палете 3 короба из 84. Короба …78 и …61 остались в списке.",
      "The pallet now has 3 of 84 cases. Cases …78 and …61 are still listed.",
    ) +
    "</div>" +
    "<button class='anchor' id='printDemo' hidden>" +
    t("Закрыть палету и напечатать ", "Close pallet and print ") +
    icons.arrow +
    "</button>" +
    "<div class='state' id='printResult' tabindex='-1' role='status' hidden><strong>" +
    t("Этикетка напечатана", "Label printed") +
    "</strong>" +
    t(
      "Палета закрыта досрочно. В ней 3 короба — …78, …61 и …54.",
      "Pallet closed early with three cases, …78, …61 and …54.",
    ) +
    "</div>" +
    "<button class='anchor' id='resetDemo' hidden>" +
    t("Повторить пример ", "Try again ") +
    icons.arrow +
    "</button>",
);
depot.insertAdjacentHTML(
  "beforeend",
  "<button class='anchor' id='otherPallets'>" +
    t("Другие примеры на ТСД ", "More handheld examples ") +
    icons.arrow +
    "</button>",
);
$("#otherPallets").onclick = () => chooseStep(0, true);
function showScanResult(print: boolean) {
  all(".step").forEach((el) => {
    el.hidden = true;
    el.setAttribute("aria-pressed", "false");
  });
  $("#fixScan").hidden = true;
  scanNote.textContent =
    t("Демопалета · ", "Demo pallet · ") + (print ? 3 : 2) + t(" из 3", " of 3");
  $("#correctResult").hidden = $("#printDemo").hidden = print;
  $("#printResult").hidden = $("#resetDemo").hidden = !print;
  const state = $(print ? "#printResult" : "#correctResult");
  $("#terminal").replaceChildren(
    device({
      device: "tsd",
      img: print ? "print-demo" : "scan-demo",
      title: t("Демопалета", "Demo pallet"),
      alt: state.innerText.replace(/\\n/g, ". "),
    }),
  );
  focusInstruction(state, $(print ? "#resetDemo" : "#printDemo"));
}
$("#fixScan").onclick = () => showScanResult(false);
$("#printDemo").onclick = () => showScanResult(true);
$("#resetDemo").onclick = () => chooseStep(1, true);
function showPallet(open: boolean) {
  $("#palletExample").hidden = !open;
  $("#showError").setAttribute("aria-expanded", String(open));
  if (open) chooseStep(1, true);
  else {
    $("#showError").focus({ preventScroll: true });
    $("#showError").scrollIntoView({ block: "center", behavior: "instant" });
  }
}
$("#showError").onclick = () => showPallet(Boolean($("#palletExample").hidden));
$("#collapsePallet").onclick = () => showPallet(false);
$("#seeLabel").onclick = () => {
  origin = $("#seeLabel");
  openViewer(exchange[0]);
};
const docLink = document.createElement("button");
docLink.className = "reportLink anchor";
docLink.setAttribute("aria-haspopup", "dialog");
docLink.onclick = () => {
  origin = docLink;
  $("#documentView button").click();
};
function showDocument(i: number, activated = false) {
  const choices = all(".reports .reportChoice"),
    choice = choices[i],
    op = exchange[i];
  if (!op || !choice) return;
  choices.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
  docLink.innerHTML =
    (i ? t("Показать документ", "View document") : t("Показать этикетку", "View label")) +
    icons.arrow;
  choice.after(docLink);
  if (activated) {
    const first = choice.getBoundingClientRect(),
      last = docLink.getBoundingClientRect();
    if (last.height > 0 && (last.bottom > innerHeight - 8 || first.top < 8))
      window.scrollBy({
        top:
          first.top < 8 ? first.top - 12 : Math.min(first.top - 12, last.bottom - innerHeight + 12),
        behavior: "instant",
      });
  }
  $("#documentView").replaceChildren(device(op));
  $("#result").textContent = op.result;
}
all(".reports .reportChoice").forEach((button, i) => {
  button.onclick = () => showDocument(i, true);
});
docLink.innerHTML = t("Показать документ", "View document") + icons.arrow;
$(".reports").append(docLink);
$(".laptop .magnify").onclick = () => $("#documentView button").click();

$(".scene .magnify").onclick = () => $("#terminal button").click();
let officeOverview = true;
const narrowWork = matchMedia("(max-width:960px), (max-height:650px)");
function syncStep() {
  const link = $<HTMLAnchorElement>(".demoNext"),
    i = link.hash === "#status" ? 1 : 0,
    label = $("#workStep span");
  label.textContent = officeOverview
    ? $(".tabbar button").getAttribute("aria-pressed") === "true"
      ? t("Упаковка", "Packing")
      : t("Контроль выпуска", "Output tracking")
    : narrowWork.matches
      ? i + 1 + t(" из 3 · ", " of 3 · ") + tasks[i].title
      : t("Демосмена · ", "Demo shift · ") + (i + 1) + t(" из 3", " of 3");
  link.innerHTML =
    (officeOverview
      ? t("Пройти демосмену", "Explore a demo shift")
      : i
        ? t("Ответ ЧЗ", "Chestny ZNAK response")
        : narrowWork.matches
          ? t("В офис", "Go to office")
          : t("Выпуск в офисе", "Check output")) + icons.arrow;
  if (narrowWork.matches) $("#workStep").append(link);
  else $(".taskCopy .guide").before(link);
}
narrowWork.addEventListener("change", syncStep);
function chooseTask(i: number, overview = false) {
  officeOverview = overview;
  const task =
    overview && !i
      ? {
          ...tasks[0],
          head: t("Упаковка на станции", "Packing at the station"),
          body: t(
            "Оператор видит товар, план смены и открытый короб. При сканировании программа проверяет код и предупреждает о повторах.",
            "The operator sees the product, shift target and open case. Markiro checks each code and flags duplicates.",
          ),
          detail: t(
            "На экране станции осталась одна бутылка до полного короба. Проследите за её путём от скана до ответа «Честного знака».",
            "One more bottle will fill the case. Follow it from the scan to the Chestny ZNAK response.",
          ),
        }
      : overview
        ? office
        : tasks[i];
  if (!task) return;
  $("#workStep").innerHTML = "<span></span>";
  all(".tabbar button").forEach((el, j) => el.setAttribute("aria-pressed", String(j === i)));
  $(".taskView>div").replaceChildren(device(task));
  const target = overview ? "#station" : i ? "#status" : "#office";
  $(".taskCopy").innerHTML =
    '<h2 id="officeHeading">' +
    task.head +
    "</h2><p>" +
    task.body +
    "</p><p>" +
    task.detail +
    "</p>" +
    '<a class="anchor demoNext" ' +
    (i && !overview ? 'aria-haspopup="dialog" ' : "") +
    'href="' +
    target +
    '">' +
    (i ? t("Ответ ЧЗ", "Chestny ZNAK response") : t("Выпуск в офисе", "Check output")) +
    icons.arrow +
    "</a>" +
    '<a class="anchor guide" href="' +
    task.url +
    '">' +
    task.link +
    icons.ext +
    "</a>";
  syncStep();
}
all(".tabbar button").forEach((b, i) => {
  b.onclick = () => {
    if (b.getAttribute("aria-pressed") === "true") return;
    const hash = officeOverview ? (i ? "#work" : "#packing") : i ? "#office" : "#station";
    if (location.hash !== hash) history.pushState(null, "", hash);
    chooseTask(i, officeOverview);
  };
});
syncStep();
$(".taskView .magnify").onclick = () => $(".taskView .device").click();
function navigateTo(hash: string, focus = false, trigger: HTMLElement | null = null) {
  if (["#workplaces", "#tsd", "#pc", "#together"].includes(hash)) {
    const section = $("#workplaces"),
      key = hash.slice(1);
    setWorkplace(workViews.includes(key) ? key : "together");
    if (focus) {
      section.tabIndex = -1;
      section.focus({ preventScroll: true });
    }
    section.scrollIntoView({ block: "start", behavior: "instant" });
    return;
  }
  if (hash === "#status") {
    if (!trigger) {
      chooseTask(1);
      $(".windows").scrollIntoView({ block: "start", behavior: "instant" });
    }
    origin = trigger || $(".demoNext");
    showDocument(2);
    $("#documentView button").click();
    return;
  }
  if (hash === "#unf") {
    const el = $("#unf");
    if (focus) el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "start" });
    return;
  }
  if (hash === "#offline" || hash === "#faq-unf") {
    const el = $<HTMLDetailsElement>(hash);
    el.open = true;
    if (focus) $("summary", el).focus({ preventScroll: true });
    el.scrollIntoView({ block: "center" });
    return;
  }
  switch (hash) {
    case "#packing":
    case "#station":
      chooseTask(0, hash === "#packing");
      break;
    case "#work":
    case "#office":
      chooseTask(1, hash === "#work");
      break;
    case "#chz":
      showDocument(2);
      break;
    default:
      return;
  }
  const target = $(hash === "#chz" ? ".exchange" : ".windows");
  if (focus) {
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  target.scrollIntoView({ block: "start" });
}
document.addEventListener("click", (e) => {
  const a = e.target instanceof Element ? e.target.closest("a") : null;
  if (
    !a ||
    a.pathname !== location.pathname ||
    a.origin !== location.origin ||
    ![
      "#workplaces",
      "#station",
      "#office",
      "#status",
      "#chz",
      "#work",
      "#offline",
      "#unf",
    ].includes(a.hash) ||
    e.metaKey ||
    e.ctrlKey ||
    e.shiftKey
  )
    return;
  e.preventDefault();
  if (a.hash === "#status") {
    navigateTo(a.hash, true, a);
    return;
  }
  if (location.hash !== a.hash) history.pushState(null, "", a.hash);
  navigateTo(a.hash, true);
});
window.addEventListener("hashchange", () => {
  if (!dialogState()) navigateTo(location.hash);
});

if (location.hash) void document.fonts.ready.then(() => navigateTo(location.hash));
