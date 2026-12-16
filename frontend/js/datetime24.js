"use strict";
// 24-hour date and time entry. Chrome draws <input type="datetime-local"> in
// the computer's regional format, which is often 12-hour (AM/PM). Each such
// input is shown instead as a date box plus a 24-hour "HH:MM" time box. The
// original input stays in the page, visually hidden, and keeps the value
// ("YYYY-MM-DDTHH:MM"); edits set it and fire "input" and "change", and code
// that sets .value updates the two boxes. Inputs added later (engine rows,
// dialogs) are picked up automatically.

const DT24_SELECTOR = 'input[type="datetime-local"]';
const dt24ValueDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");

// "1830", "18:30", "18.30", "18 30", "6:5", "6" -> "18:30" / "06:05" / "06:00"; null if invalid.
function parseTime24(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  let hours;
  let minutes;
  const parts = raw.split(/[:.\sHh]+/).filter(Boolean);
  if (parts.length >= 2) {
    [hours, minutes] = parts;
  } else if (/^\d{3,4}$/.test(raw)) {
    hours = raw.slice(0, raw.length - 2);
    minutes = raw.slice(-2);
  } else {
    hours = raw;
    minutes = "0";
  }
  if (!/^\d{1,2}$/.test(hours) || !/^\d{1,2}$/.test(minutes)) return null;
  const h = Number(hours);
  const m = Number(minutes);
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function enhanceDateTime24(input) {
  if (!input || input.dataset.dt24Ready) return;
  input.dataset.dt24Ready = "1";

  const wrap = document.createElement("div");
  wrap.className = "dt24";
  input.before(wrap);
  const date = document.createElement("input");
  date.type = "date";
  date.className = "dt24-date";
  const time = document.createElement("input");
  time.type = "text";
  time.className = "dt24-time";
  time.inputMode = "numeric";
  time.autocomplete = "off";
  time.maxLength = 5;
  time.placeholder = "HH:MM";
  time.title = "Time, 24-hour (e.g. 18:30)";
  time.setAttribute("aria-label", "Time (24-hour, HH:MM)");
  wrap.append(input, date, time);
  input.classList.add("vs-native");
  input.tabIndex = -1;
  input.setAttribute("aria-hidden", "true");
  if (input.id) {
    date.id = `${input.id}__date`;
    time.id = `${input.id}__time`;
    document.querySelectorAll(`label[for="${CSS.escape(input.id)}"]`).forEach((label) => {
      label.htmlFor = date.id;
    });
  }
  input._dt24 = { date, time };

  const commit = () => {
    const hhmm = parseTime24(time.value);
    const next = date.value && hhmm ? `${date.value}T${hhmm}` : "";
    if (dt24ValueDescriptor.get.call(input) === next) return;
    dt24ValueDescriptor.set.call(input, next);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  date.addEventListener("input", commit);
  date.addEventListener("change", commit);
  time.addEventListener("input", () => {
    time.value = time.value.replace(/[^\d:.\s]/g, "");
    time.classList.remove("is-invalid");
    // Update as soon as the time is complete, so live calculations follow.
    if (/^\d{1,2}[:.\s]\d{2}$|^\d{4}$/.test(time.value.trim())) commit();
  });
  time.addEventListener("blur", () => {
    if (!time.value.trim()) return commit();
    const hhmm = parseTime24(time.value);
    time.classList.toggle("is-invalid", !hhmm);
    if (hhmm) time.value = hhmm;
    commit();
  });
  time.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    // Up / Down change the time by a minute (with Shift, by an hour).
    event.preventDefault();
    const hhmm = parseTime24(time.value) || "00:00";
    let total = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
    total += (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 60 : 1);
    total = (total + 1440) % 1440;
    time.value = `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
    commit();
  });
  input.addEventListener("focus", () => date.focus());

  Object.defineProperty(input, "value", {
    configurable: true,
    get() { return dt24ValueDescriptor.get.call(this); },
    set(value) { dt24ValueDescriptor.set.call(this, value); dt24Refresh(this); },
  });
  // Mirror disabled / read-only / invalid marking onto the visible boxes.
  new MutationObserver(() => dt24Refresh(input)).observe(input, {
    attributes: true, attributeFilter: ["disabled", "readonly", "class", "min", "max"],
  });
  dt24Refresh(input);
}

function dt24Refresh(input) {
  const parts = input._dt24;
  if (!parts) return;
  const value = dt24ValueDescriptor.get.call(input);
  const [day, clock] = value ? value.split("T") : ["", ""];
  if (parts.date.value !== day) parts.date.value = day || "";
  const hhmm = clock ? clock.slice(0, 5) : "";
  if (document.activeElement !== parts.time || parseTime24(parts.time.value) !== hhmm) {
    if (hhmm || document.activeElement !== parts.time) parts.time.value = hhmm;
  }
  for (const box of [parts.date, parts.time]) {
    box.disabled = input.disabled;
    box.readOnly = input.readOnly;
  }
  parts.date.min = (input.min || "").slice(0, 10);
  parts.date.max = (input.max || "").slice(0, 10);
  const invalid = input.classList.contains("is-invalid");
  parts.date.classList.toggle("is-invalid", invalid);
  if (invalid) parts.time.classList.add("is-invalid");
}

function enhanceDateTimes24(root = document) {
  if (root.matches?.(DT24_SELECTOR)) enhanceDateTime24(root);
  root.querySelectorAll?.(DT24_SELECTOR).forEach(enhanceDateTime24);
}

new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    mutation.addedNodes.forEach((node) => {
      if (node.nodeType === 1) enhanceDateTimes24(node);
    });
  }
}).observe(document.documentElement, { childList: true, subtree: true });
enhanceDateTimes24();
