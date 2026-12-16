"use strict";
// Type-to-filter for vessel dropdowns. Any <select data-vessel-select> gets a
// button that opens a list with a search box: typing narrows the list (every
// word, any order, also matching the vessel code and project heading), arrow keys move,
// Enter picks, Escape closes. The real <select> stays in the page, visually
// hidden, and keeps the value: picking sets it and fires "input" and
// "change", so existing code (onchange handlers, .value reads, option
// rebuilds) works unchanged. Selects added later (dialogs, table rows) are
// picked up automatically.

const VS_SELECTOR = "select[data-vessel-select]";
const vsSelectProps = ["value", "selectedIndex"].map((name) => [
  name,
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, name),
]);
let vsOpenState = null;

function enhanceVesselSelect(select) {
  if (!select || select.dataset.vsReady) return;
  select.dataset.vsReady = "1";

  const wrap = document.createElement("div");
  wrap.className = "vs-wrap";
  if (select.classList.contains("master-inline-input")) wrap.classList.add("vs-inline");
  select.before(wrap);
  wrap.append(select);
  select.classList.add("vs-native");
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");

  const button = document.createElement("button");
  button.type = "button";
  button.className = "vs-display";
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  if (select.id) {
    button.id = `${select.id}__picker`;
    document.querySelectorAll(`label[for="${CSS.escape(select.id)}"]`).forEach((label) => {
      label.htmlFor = button.id;
    });
  }
  wrap.append(button);
  select._vsButton = button;

  button.addEventListener("click", () => vsToggle(select));
  button.addEventListener("keydown", (event) => {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      vsOpen(select);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Start typing on the closed dropdown: open it with that letter.
      event.preventDefault();
      vsOpen(select, event.key);
    }
  });
  select.addEventListener("focus", () => button.focus());
  select.addEventListener("change", () => vsRefresh(select));
  new MutationObserver(() => {
    vsRefresh(select);
    if (vsOpenState?.select === select) vsRenderList();
  }).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });

  // Code that sets .value or .selectedIndex directly updates the button too.
  for (const [name, descriptor] of vsSelectProps) {
    Object.defineProperty(select, name, {
      configurable: true,
      get() { return descriptor.get.call(this); },
      set(value) { descriptor.set.call(this, value); vsRefresh(this); },
    });
  }
  vsRefresh(select);
}

function vsRefresh(select) {
  const button = select._vsButton;
  if (!button) return;
  const option = select.options[select.selectedIndex];
  const text = option ? option.textContent.trim() : "";
  button.textContent = text || "Select vessel";
  button.classList.toggle("vs-placeholder", !option || option.value === "");
  button.disabled = select.disabled;
  button.title = text;
}

function vsToggle(select) {
  if (vsOpenState?.select === select) vsClose(true);
  else vsOpen(select);
}

function vsOpen(select, firstKey = "") {
  if (select.disabled) return;
  vsClose(false);
  const panel = document.createElement("div");
  panel.className = "vs-panel";
  panel.innerHTML = `<input class="vs-search" type="search" autocomplete="off"
      placeholder="Type to filter vessels" aria-label="Filter vessels" />
    <div class="vs-list" role="listbox"></div>`;
  document.body.append(panel);
  const input = panel.querySelector(".vs-search");
  vsOpenState = { select, panel, input, active: -1 };
  select._vsButton.setAttribute("aria-expanded", "true");

  input.value = firstKey;
  input.addEventListener("input", () => { vsOpenState.active = -1; vsRenderList(); });
  input.addEventListener("keydown", vsOnKey);
  panel.addEventListener("mousedown", (event) => {
    const item = event.target.closest(".vs-item");
    if (item) {
      event.preventDefault();
      vsPick(Number(item.dataset.index));
    } else if (event.target !== input) {
      event.preventDefault(); // keep focus in the search box
    }
  });
  vsRenderList();
  vsPosition();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

// The options as {index, text, group}; group is the <optgroup> (project).
function vsItems(select) {
  return [...select.options].map((option, index) => ({
    index,
    text: option.textContent.trim(),
    code: option.dataset.code || "",
    group: option.parentElement.tagName === "OPTGROUP" ? option.parentElement.label : "",
    disabled: option.disabled,
  }));
}

function vsRenderList() {
  const state = vsOpenState;
  if (!state) return;
  const words = state.input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = vsItems(state.select).filter((item) =>
    !item.disabled && words.every((word) => `${item.text} ${item.code} ${item.group}`.toLowerCase().includes(word)));
  state.visible = matches.map((item) => item.index);
  if (state.active === -1 || !state.visible.includes(state.active)) {
    const current = state.select.selectedIndex;
    state.active = !words.length && state.visible.includes(current) ? current : (state.visible[0] ?? -1);
  }
  let html = "";
  let lastGroup = null;
  for (const item of matches) {
    if (item.group !== lastGroup) {
      if (item.group) html += `<div class="vs-group">${esc(item.group)}</div>`;
      lastGroup = item.group;
    }
    const selected = item.index === state.select.selectedIndex;
    html += `<div class="vs-item${item.index === state.active ? " active" : ""}${selected ? " selected" : ""}${item.group ? " grouped" : ""}"
      role="option" aria-selected="${selected}" data-index="${item.index}">${esc(item.text) || "&nbsp;"}${item.code ? `<span class="vs-code">${esc(item.code)}</span>` : ""}</div>`;
  }
  const list = state.panel.querySelector(".vs-list");
  list.innerHTML = html || '<div class="vs-empty">No vessels match.</div>';
  list.querySelector(".vs-item.active")?.scrollIntoView({ block: "nearest" });
}

function vsOnKey(event) {
  const state = vsOpenState;
  if (!state) return;
  const position = state.visible.indexOf(state.active);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next = Math.min(Math.max(position + step, 0), state.visible.length - 1);
    state.active = state.visible[next] ?? -1;
    vsRenderList();
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (state.active !== -1) vsPick(state.active);
  } else if (event.key === "Tab") {
    vsClose(false);
  }
}

function vsPick(index) {
  const { select } = vsOpenState;
  vsClose(true);
  if (!select.isConnected || select.selectedIndex === index) return;
  select.selectedIndex = index;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function vsClose(refocus) {
  const state = vsOpenState;
  if (!state) return;
  vsOpenState = null;
  state.panel.remove();
  state.select._vsButton?.setAttribute("aria-expanded", "false");
  if (refocus && state.select.isConnected) state.select._vsButton?.focus();
}

// Below the button, or above it when there is no room below.
function vsPosition() {
  const state = vsOpenState;
  if (!state) return;
  if (!state.select.isConnected) return vsClose(false);
  const rect = state.select._vsButton.getBoundingClientRect();
  const panel = state.panel;
  const width = Math.max(rect.width, 280);
  panel.style.width = `${width}px`;
  panel.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  const below = window.innerHeight - rect.bottom - 8;
  const above = rect.top - 8;
  const height = Math.min(panel.scrollHeight, 360);
  if (below >= height || below >= above) {
    panel.style.top = `${rect.bottom + 4}px`;
    panel.style.bottom = "";
    panel.style.maxHeight = `${Math.max(160, below - 4)}px`;
  } else {
    panel.style.top = "";
    panel.style.bottom = `${window.innerHeight - rect.top + 4}px`;
    panel.style.maxHeight = `${Math.max(160, above - 4)}px`;
  }
}

document.addEventListener("mousedown", (event) => {
  const state = vsOpenState;
  if (!state) return;
  if (state.panel.contains(event.target) || state.select._vsButton.contains(event.target)) return;
  vsClose(false);
}, true);
// Escape closes the list only, not a dialog it sits in (dialogs listen on
// document in the capture phase; window's capture phase runs first).
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && vsOpenState) {
    event.stopPropagation();
    event.preventDefault();
    vsClose(true);
  }
}, true);
window.addEventListener("resize", () => vsClose(false));
window.addEventListener("scroll", (event) => {
  if (vsOpenState && !vsOpenState.panel.contains(event.target)) vsPosition();
}, true);

function enhanceVesselSelects(root = document) {
  if (root.matches?.(VS_SELECTOR)) enhanceVesselSelect(root);
  root.querySelectorAll?.(VS_SELECTOR).forEach(enhanceVesselSelect);
}

new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    mutation.addedNodes.forEach((node) => {
      if (node.nodeType === 1) enhanceVesselSelects(node);
    });
  }
}).observe(document.documentElement, { childList: true, subtree: true });
enhanceVesselSelects();
