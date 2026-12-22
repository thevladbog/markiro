import dialogStyles from "../../styles/production-dialogs.css?inline";

// Native dialogs start hidden. Bundle their styles with the deferred controller so
// the first paint never waits for dialog CSS and the first click needs no request.
const sheet = document.createElement("style");
sheet.textContent = dialogStyles;
document.head.append(sheet);

export function $<T extends HTMLElement = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error("Missing home page element: " + selector);
  return element;
}
export function all<T extends HTMLElement = HTMLElement>(selector: string) {
  return Array.from(document.querySelectorAll<T>(".production " + selector));
}

// Each nested dialog owns one history entry. Changing tabs does not push a new entry.
export function dialogState(state: unknown = history.state) {
  if (
    !state ||
    typeof state !== "object" ||
    !("layer" in state) ||
    typeof state.layer !== "string" ||
    !("depth" in state) ||
    typeof state.depth !== "number" ||
    !Number.isSafeInteger(state.depth) ||
    state.depth < 1
  )
    return null;
  return { layer: state.layer, depth: state.depth };
}
const layers: HTMLDialogElement[] = [];
let afterBack: (() => void) | undefined;
export function dismiss(el: HTMLDialogElement, then?: () => void) {
  if (!el.open) return;
  if (dialogState()?.layer === el.id) {
    afterBack = then;
    history.back();
  } else {
    layers.splice(layers.indexOf(el), 1);
    el.close();
    then?.();
  }
}
all<HTMLDialogElement>("dialog").forEach((el) => {
  $(".close", el).onclick = () => dismiss(el);
  el.addEventListener("cancel", (e) => {
    e.preventDefault();
    dismiss(el);
  });
  el.addEventListener("click", (e) => {
    const r = el.getBoundingClientRect();
    if (
      e.target === el &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    )
      dismiss(el);
  });
});
export function openDialog(el: HTMLDialogElement) {
  if (!el.open) {
    layers.push(el);
    history.pushState({ layer: el.id, depth: layers.length }, "", location.href);
    el.showModal();
  }
  el.scrollTop = 0;
}
window.addEventListener("popstate", (e) => {
  const state = dialogState(e.state);
  const depth = state?.depth ?? 0;
  while (layers.length > depth) layers.pop()?.close();
  if (depth === layers.length + 1 && state?.layer) {
    const el = document.getElementById(state.layer);
    if (el instanceof HTMLDialogElement && !el.open) {
      layers.push(el);
      el.showModal();
    }
  }
  if (afterBack) {
    const run = afterBack;
    afterBack = undefined;
    requestAnimationFrame(run);
  }
});
if (dialogState()?.layer) history.replaceState(null, "", location.href);
