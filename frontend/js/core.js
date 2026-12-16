"use strict";
// Shared state, messages, navigation and URL routing, dialogs, the API
// client and formatting helpers. Loaded first; everything else uses it.

const $ = (id) => document.getElementById(id),
  // Local calendar date (YYYY-MM-DD). toISOString() would give the UTC date,
  // which is still "yesterday" in India until 05:30.
  isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
  today = () => isoDate(new Date()),
  n = (v) => Number(v || 0),
  // Quantities are always shown with two decimals: 1,470.00
  TWO_DP = { minimumFractionDigits: 2, maximumFractionDigits: 2 },
  f = (v) => (v == null ? "—" : n(v).toLocaleString(undefined, TWO_DP)),
  // A stored number for an input box: two decimals ("1470.000" -> "1470.00"),
  // or exact if it really has more ("12.345"), so editing never rounds a
  // value by accident.
  inputNumber = (v) => {
    if (v == null || v === "" || !Number.isFinite(Number(v))) return "";
    const exact = String(Number(v));
    return (exact.split(".")[1] || "").length > 2 ? exact : Number(v).toFixed(2);
  };
let me,
  projects = [],
  sites = [],
  vessels = [],
  vesselTypes = [],
  equipment = [],
  currentUsers = [],
  activeShift,
  engineRowSequence = 0,
  engineDefaultShiftDate = "",
  adminSelectedShift,
  adminEngineEvents = [],
  adminEditingEngineEventId = null,
  adminFuelTransactions = [],
  adminTransfers = [],
  adminSoundings = [],
  adminShiftAttachments = [],
  adminProductionRecords = [],
  adminEditingProductionId = null,
  transferShifts = null,
  transferShiftRequest = 0,
  globalMessageTimer = null;

const token = () => sessionStorage.getItem("insitefuel.session");
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
function message(text, type = "info") {
  clearTimeout(globalMessageTimer);
  const kind =
    type === "error" ? "err" : type === "success" ? "ok" : type === "warn" ? "warn" : "";
  const role = type === "error" ? "alert" : "status";
  // Errors and warnings usually need reading, so they stay up longer.
  const duration = type === "error" ? 8000 : type === "warn" ? 6000 : 3500;
  $("globalMsg").innerHTML =
    `<div class="note note-${kind} global-toast" role="${role}" aria-live="${type === "error" ? "assertive" : "polite"}" style="--toast-duration:${duration}ms">
      <span class="global-toast-text">${esc(text)}</span>
      <button class="global-toast-close" type="button" aria-label="Dismiss notification" title="Dismiss" onclick="dismissMessage()">&times;</button>
      <span class="global-toast-progress" aria-hidden="true"><span></span></span>
    </div>`;
  globalMessageTimer = setTimeout(dismissMessage, duration);
}

function dismissMessage() {
  clearTimeout(globalMessageTimer);
  globalMessageTimer = null;
  $("globalMsg").replaceChildren();
}

// ============================================================
// ROLES, NAVIGATION AND SHARED UI HELPERS
// ============================================================

const ROLE_LABELS = { ADMIN: "Administrator", MANAGER: "Manager", OPERATOR: "Operator" };
const isAdmin = () => me?.role === "ADMIN";
const isManager = () => ["MANAGER", "ADMIN"].includes(me?.role);

// id -> display name, loaded for administrators (the users API is admin-only).
let userNames = new Map();

async function loadUserNames() {
  if (!isAdmin()) return;
  try {
    const users = await api("/api/users");
    userNames = new Map(users.map((user) => [Number(user.id), user.full_name || user.username]));
  } catch (_) {
    userNames = new Map();
  }
}

function userDisplayName(userId) {
  if (userId === null || userId === undefined) return "System";
  if (me && Number(userId) === Number(me.id)) return me.full_name || me.username;
  return userNames.get(Number(userId)) || `User #${userId}`;
}

function initials(name) {
  return String(name || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("") || "?";
}

// Page metadata: title, subtitle, minimum role and the loader run on entry.
const PAGES = {
  shift: { title: "Fuel shift", subtitle: "Record fuel received, engine running and attachments, then close the shift." },
  transfers: { title: "Transfers", subtitle: "Move fuel between vessels and issue fuel to untracked vessels." },
  dashboard: { title: "Dashboard", subtitle: "Fuel balances, consumption and efficiency across the fleet.", role: "MANAGER" },
  reports: { title: "Reports", subtitle: "Shift-by-shift fuel report with CSV and Excel export.", role: "MANAGER" },
  charts: { title: "Charts", subtitle: "Compare consumption and engine performance between vessels.", role: "MANAGER" },
  production: { title: "Production", subtitle: "Production quantities recorded against shifts.", role: "MANAGER" },
  soundings: { title: "Soundings", subtitle: "Sounding photos per shift and vessels with missing soundings.", role: "MANAGER" },
  masters: { title: "Masters", subtitle: "Projects, sites, vessels, equipment and thresholds.", role: "MANAGER" },
  adminShifts: { title: "Shift management", subtitle: "Find any shift, correct its records and reconcile later shifts.", role: "ADMIN" },
  audit: { title: "Audit log", subtitle: "Every change made in the system, who made it and why.", role: "ADMIN" },
  users: { title: "Users & backup", subtitle: "User accounts, roles, project access and database backups.", role: "ADMIN" },
  lubricants: { title: "Lubricants", subtitle: "Lubricant stock on each vessel: received, consumed and transferred.", role: "ADMIN" },
  iotInbox: { title: "IoT inbox", subtitle: "Data received from on-board sensors and its processing status.", role: "ADMIN" },
};

function canAccessPage(page) {
  const required = PAGES[page]?.role;
  if (!required) return true;
  return required === "ADMIN" ? isAdmin() : isManager();
}

// The open page is kept in the URL hash (#/transfers) so refresh, the back
// button and bookmarks work. Only the page is routed, not its filters.
let currentPage = null;

function pageFromHash(hash = location.hash) {
  const page = hash.replace(/^#\/?/, "");
  return PAGES[page] ? page : null;
}

function setPageHash(page, mode) {
  if (mode === "none" || location.hash === `#/${page}`) return;
  history[mode === "replace" ? "replaceState" : "pushState"](null, "", `#/${page}`);
}

async function showPage(page, { load = true, history: historyMode = "push" } = {}) {
  if (!PAGES[page] || !$(page)) return;
  if (!canAccessPage(page)) {
    message("You don't have access to that page.", "error");
    if (currentPage) setPageHash(currentPage, "replace");
    return;
  }
  currentPage = page;
  setPageHash(page, historyMode);
  document.querySelectorAll(".tabPage").forEach((x) => x.classList.toggle("hidden", x.id !== page));
  document.querySelectorAll(".tab-btn").forEach((x) => x.classList.toggle("active", x.dataset.page === page));
  document.querySelectorAll(".nav-group").forEach((group) =>
    group.classList.toggle("has-active", Boolean(group.querySelector(`.tab-btn[data-page="${page}"]:not(.top-quick-dup)`))),
  );
  closeNavMenus();
  $("pageTitle").textContent = PAGES[page].title;
  $("pageSubtitle").textContent = PAGES[page].subtitle;
  document.title = `${PAGES[page].title} · InsiteFuel`;
  toggleSidebar(false);
  window.scrollTo({ top: 0 });
  if (!load) return;
  try {
    if (page === "transfers") {
      await loadTransfers();
      if (me.role === "OPERATOR") showTransferView("issues");
    }
    if (page === "production") await loadProduction();
    if (page === "soundings") await loadSoundingShift();
    if (page === "dashboard") await loadDashboard();
    if (page === "reports") await loadShiftFuelReport();
    if (page === "charts") await loadCharts();
    if (page === "users") await loadUsers();
    if (page === "adminShifts") await loadAdminShifts();
    if (page === "audit") await loadAudit(true);
    if (page === "iotInbox") await loadIotPayloads();
    if (page === "lubricants") await loadLubricantsPage();
  } catch (e) {
    message(e.message, "error");
  }
}

// Navigation layout ("top" bar or "side" bar) is a per-browser preference.
const NAV_LAYOUT_KEY = "insitefuel.navLayout";

function applyNavLayout(layout) {
  const top = layout !== "side";
  document.body.classList.toggle("nav-top", top);
  document.body.classList.remove("nav-open");
  const label = $("layoutToggleLabel");
  if (label) label.textContent = top ? "Sidebar" : "Top bar";
  $("layoutToggleIcon")?.setAttribute("d", top ? "M9 3v18" : "M3 9h18");
  $("layoutToggle")?.setAttribute("title", top ? "Show navigation as a sidebar" : "Show navigation as a top bar");
}

function toggleNavLayout() {
  const next = document.body.classList.contains("nav-top") ? "side" : "top";
  localStorage.setItem(NAV_LAYOUT_KEY, next);
  applyNavLayout(next);
}

applyNavLayout(localStorage.getItem(NAV_LAYOUT_KEY) || "top");

// Top bar dropdowns: the Management / Admin groups and the account menu.
function closeNavMenus(except = null) {
  document.querySelectorAll(".nav-group-menu.open, .account-menu.open").forEach((menu) => {
    if (menu === except) return;
    menu.classList.remove("open");
    menu.querySelector("[aria-expanded]")?.setAttribute("aria-expanded", "false");
  });
}

function toggleNavGroup(button) {
  const group = button.closest(".nav-group-menu");
  const open = !group.classList.contains("open");
  closeNavMenus(group);
  group.classList.toggle("open", open);
  button.setAttribute("aria-expanded", String(open));
}

function toggleAccountMenu() {
  const menu = $("accountMenu");
  const open = !menu.classList.contains("open");
  closeNavMenus(menu);
  menu.classList.toggle("open", open);
  menu.querySelector(".account-trigger").setAttribute("aria-expanded", String(open));
}

document.addEventListener("click", (event) => {
  if (!event.target.closest(".nav-group-menu, .account-menu")) closeNavMenus();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeNavMenus();
});

function toggleSidebar(force) {
  const open = force ?? !document.body.classList.contains("nav-open");
  document.body.classList.toggle("nav-open", open);
}

// Human-readable labels and colours for workflow statuses.
const STATUS_META = {
  OPEN: ["Open", "ok"],
  CLOSED: ["Closed", "gray"],
  INITIATED: ["Initiated", "info"],
  // Transfers: RECEIVING_CONFIRMED and BALANCES_UPDATED are the stored names
  // of "received, awaiting approval" and "approved". MANAGER_REVIEW only
  // appears on old transfers and means the same as RECEIVING_CONFIRMED.
  RECEIVING_CONFIRMED: ["Awaiting approval", "warn"],
  MANAGER_REVIEW: ["Awaiting approval", "warn"],
  BALANCES_UPDATED: ["Approved", "ok"],
  APPROVED: ["Approved", "ok"],
  REJECTED: ["Rejected", "bad"],
  VOIDED: ["Voided", "gray"],
  PENDING: ["Pending", "warn"],
  PROCESSED: ["Processed", "ok"],
  READY: ["Ready", "info"],
  AWAITING_MAPPING: ["Awaiting mapping", "warn"],
  DUPLICATE: ["Duplicate", "gray"],
  FAILED: ["Failed", "bad"],
};

function statusLabel(status) {
  return STATUS_META[status]?.[0] || String(status ?? "—").replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
}

function statusPill(status) {
  const tone = STATUS_META[status]?.[1] || "gray";
  return `<span class="pill pill-${tone}">${esc(statusLabel(status))}</span>`;
}

// Shift name plus the single-shift-day note, as escaped HTML.
function shiftNameWithNote(shift) {
  const note = shift?.source === "SINGLE_SHIFT"
    ? " (not worked)"
    : shift?.single_shift_day ? " (only shift of the day)" : "";
  return `${esc(shift?.shift_name ?? "")}${note ? `<span class="muted">${esc(note)}</span>` : ""}`;
}

function shiftNameLabel(name) {
  return name === "MORNING" ? "Morning" : name === "EVENING" ? "Evening" : String(name || "");
}

// ============================================================
// DIALOGS — styled replacements for prompt() / confirm()
// ============================================================

// openDialog resolves with the field values (object keyed by field name)
// when confirmed, or null when cancelled.
//   fields: [{ name, label, type, value, options, required, help, min, step,
//              placeholder, rows, validate(value, values) -> error string }]
function openDialog({
  title,
  message: text = "",
  html = "",
  fields = [],
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  wide = false,
  confirmDisabled = false,
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    const titleId = `dlg-${Date.now()}`;
    overlay.setAttribute("aria-labelledby", titleId);

    const fieldHtml = fields
      .map((field, index) => {
        const id = `${titleId}-f${index}`;
        const value = field.type === "number" ? inputNumber(field.value) : field.value ?? "";
        const required = field.required ? " required" : "";
        let control;
        if (field.type === "select") {
          control = `<select id="${id}" name="${esc(field.name)}"${required}${field.vesselPicker ? " data-vessel-select" : ""}>${(field.options || [])
            .map((option) => {
              const [optionValue, optionLabel] = Array.isArray(option) ? option : [option, option];
              return `<option value="${esc(optionValue)}"${String(optionValue) === String(value) ? " selected" : ""}>${esc(optionLabel)}</option>`;
            })
            .join("")}</select>`;
        } else if (field.type === "textarea") {
          control = `<textarea id="${id}" name="${esc(field.name)}" rows="${field.rows || 3}" maxlength="${field.maxlength || 1000}" placeholder="${esc(field.placeholder || "")}"${required}>${esc(value)}</textarea>`;
        } else {
          const extra = [
            field.min != null ? `min="${field.min}"` : "",
            field.step != null ? `step="${field.step}"` : "",
            field.maxlength ? `maxlength="${field.maxlength}"` : "",
            field.autocomplete ? `autocomplete="${esc(field.autocomplete)}"` : "",
          ].join(" ");
          control = `<input id="${id}" name="${esc(field.name)}" type="${field.type || "text"}" value="${esc(value)}" placeholder="${esc(field.placeholder || "")}" ${extra}${required}>`;
        }
        return `<div class="field">
            <label for="${id}">${esc(field.label)}${field.required ? "" : ' <span class="muted">(optional)</span>'}</label>
            ${control}
            ${field.help ? `<div class="field-help">${esc(field.help)}</div>` : ""}
            <div class="field-error hidden"></div>
          </div>`;
      })
      .join("");

    overlay.innerHTML = `
      <form class="modal${wide ? " modal-wide" : ""}" novalidate>
        <div class="modal-title" id="${titleId}">${esc(title)}</div>
        <div class="modal-body">
          ${text ? `<div class="modal-message">${esc(text)}</div>` : ""}
          ${html}
          ${fieldHtml}
          <div class="note note-err dialog-error hidden"></div>
        </div>
        <div class="modal-actions">
          ${cancelLabel ? `<button type="button" class="btn btn-ghost" data-cancel>${esc(cancelLabel)}</button>` : ""}
          <button type="submit" class="btn ${danger ? "btn-danger-solid" : "btn-primary"}"${confirmDisabled ? " disabled" : ""}>${esc(confirmLabel)}</button>
        </div>
      </form>`;

    const form = overlay.querySelector("form");
    const previouslyFocused = document.activeElement;
    const close = (result) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      previouslyFocused?.focus?.();
      resolve(result);
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close(null);
      }
    };
    document.addEventListener("keydown", onKey, true);
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) close(null);
    });
    overlay.querySelector("[data-cancel]")?.addEventListener("click", () => close(null));

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const values = {};
      fields.forEach((field) => {
        const el = form.elements[field.name];
        values[field.name] = field.type === "number"
          ? (el.value.trim() === "" ? null : Number(el.value))
          : el.value;
      });
      let firstInvalid = null;
      fields.forEach((field) => {
        const el = form.elements[field.name];
        const errorEl = el.closest(".field").querySelector(".field-error");
        const raw = String(el.value ?? "").trim();
        let error = "";
        if (field.required && !raw) error = "This field is required.";
        else if (field.type === "number" && raw && !Number.isFinite(Number(raw))) error = "Enter a valid number.";
        else if (field.validate) error = field.validate(values[field.name], values) || "";
        el.classList.toggle("is-invalid", Boolean(error));
        errorEl.textContent = error;
        errorEl.classList.toggle("hidden", !error);
        if (error && !firstInvalid) firstInvalid = el;
      });
      if (firstInvalid) {
        firstInvalid.focus();
        return;
      }
      close(values);
    });

    document.body.appendChild(overlay);
    const firstField = form.querySelector("input, select, textarea");
    (firstField || form.querySelector('button[type="submit"]'))?.focus();
  });
}

async function uiConfirm(text, { title = "Please confirm", confirmLabel = "Confirm", danger = false } = {}) {
  return (await openDialog({ title, message: text, confirmLabel, danger })) !== null;
}

// "Field | Before | After" table for a confirmation dialog.
// rows: [[label, before, after]] — unchanged rows are dropped.
function diffTableHtml(rows) {
  const changed = rows.filter(([, before, after]) => String(before ?? "—") !== String(after ?? "—"));
  if (!changed.length) return "";
  return `<div class="table-wrap mt8"><table class="diff-table"><thead><tr><th></th><th>Before</th><th>After</th></tr></thead><tbody>${changed
    .map(([label, before, after]) => `<tr><td>${esc(label)}</td><td>${esc(before ?? "—")}</td><td><strong>${esc(after ?? "—")}</strong></td></tr>`)
    .join("")}</tbody></table></div>`;
}

function litresDelta(before, after) {
  if (before == null || after == null) return "";
  const delta = Number(after) - Number(before);
  if (!delta) return "";
  return ` <span class="${delta > 0 ? "change-up" : "change-down"}">(${delta > 0 ? "+" : "−"}${litres(Math.abs(delta))})</span>`;
}

// Table of shifts whose balances a correction changes, from a dry run.
function impactTableHtml(preview) {
  const rows = preview.affected_shifts || [];
  if (!rows.length) {
    return `<div class="note note-ok mt8">No shift balances change.</div>`;
  }
  const negatives = rows.filter((row) => row.negative);
  const vesselCount = new Set(rows.map((row) => row.vessel_id)).size;
  const summary = negatives.length
    ? `<div class="note note-err impact-summary"><strong>This change can't be saved.</strong> It would leave ${negatives.length === 1 ? "a shift" : `${negatives.length} shifts`} below zero: ${negatives.map((row) => esc(row.label)).join("; ")}. Correct ${negatives.length === 1 ? "that shift" : "those shifts"} first (for example engine events or transfers), then try again.</div>`
    : `<div class="note impact-summary">${rows.length === 1
      ? "Only this shift's balance changes."
      : `${rows.length} shift balances will be recalculated${vesselCount > 1 ? ` across ${vesselCount} vessels` : ", including every later shift"}. Recorded transactions stay as they are.`}</div>`;
  return `${summary}<div class="table-wrap"><table class="impact-table"><thead><tr><th>Shift</th><th class="num">Opening (L)</th><th class="num">Closing (L)</th></tr></thead><tbody>${rows
    .map((row) => {
      const opening = Number(row.old_opening) === Number(row.new_opening)
        ? litres(row.new_opening)
        : `${litres(row.old_opening)} → <strong>${litres(row.new_opening)}</strong>`;
      const closing = `${litres(row.old_closing)} → <strong>${litres(row.new_closing)}</strong>${litresDelta(row.old_closing, row.new_closing)}`;
      return `<tr class="${row.negative ? "row-danger" : ""}"><td>${esc(row.label)} ${row.status === "CLOSED" ? statusPill("CLOSED") : ""}</td><td class="num">${opening}</td><td class="num">${closing}</td></tr>`;
    })
    .join("")}</tbody></table></div>`;
}

// Preview a balance-changing correction (dry run), show its effect on this
// and later shifts, and only send it for real once the admin confirms.
// Returns the API result, or null when cancelled or blocked.
async function confirmWithImpact({ title, url, method = "POST", body, intro = "", changes = [], reason = "", confirmLabel = "Save correction", danger = false }) {
  const separator = url.includes("?") ? "&" : "?";
  const preview = await api(`${url}${separator}dry_run=true`, { method, body: JSON.stringify(body) });
  const details = `${intro ? `<p>${esc(intro)}</p>` : ""}${diffTableHtml(changes)}${reason ? `<p class="mt8"><span class="muted">Reason:</span> ${esc(reason)}</p>` : ""}`;
  if (preview.error) {
    await openDialog({
      title,
      html: `${details}<div class="note note-err mt8">${esc(preview.error)}</div>`,
      confirmLabel: "Close",
      cancelLabel: "",
      wide: true,
    });
    return null;
  }
  const ok = await openDialog({
    title,
    html: `${details}<div class="mt12"><strong>Effect on fuel balances</strong></div>${impactTableHtml(preview)}`,
    confirmLabel,
    danger,
    wide: true,
    confirmDisabled: preview.blocked,
  });
  if (!ok) return null;
  return api(url, { method, body: JSON.stringify(body) });
}

// Returns the entered string, or null when cancelled (mirrors prompt()).
async function uiPrompt(label, defaultValue = "", { title = "Enter a value", required = false, type = "text", confirmLabel = "OK", help = "", danger = false } = {}) {
  const result = await openDialog({
    title,
    fields: [{ name: "value", label, value: defaultValue ?? "", required, type: type === "textarea" ? "textarea" : type, help }],
    confirmLabel,
    danger,
  });
  if (result === null) return null;
  return result.value == null ? "" : String(result.value);
}

// Identical write requests already in flight (a double click, a repeated
// Enter) share one network call instead of posting twice.
const inFlightWrites = new Map();

function api(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  if (method === "GET" || options.body instanceof FormData) return sendApi(path, options);
  const key = `${method} ${path} ${typeof options.body === "string" ? options.body : ""}`;
  if (inFlightWrites.has(key)) return inFlightWrites.get(key);
  const request = sendApi(path, options).finally(() => inFlightWrites.delete(key));
  inFlightWrites.set(key, request);
  return request;
}

async function sendApi(path, options = {}) {
  const headers = {
    ...(options.body instanceof FormData
      ? {}
      : { "Content-Type": "application/json" }),
    ...(options.headers || {}),
  };
  if (token()) headers.Authorization = `Bearer ${token()}`;
  const r = await fetch(path, { ...options, headers });
  // A 401 means the session is gone, except on sign-in itself, where it
  // means a wrong username or password and the server's message is shown.
  if (r.status === 401 && path !== "/api/auth/login") {
    sessionStorage.removeItem("insitefuel.session");
    showLogin();
    throw Error("Session expired. Please sign in again.");
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const error = Error(data?.detail || data?.message || "Request failed");
    error.status = r.status;
    throw error;
  }
  return data;
}

function formatDateTime(value) {
  if (!value) return "-";

  const d = new Date(value);

  if (Number.isNaN(d.getTime())) {
    return value;
  }

  // Always 24-hour, whatever the computer's regional setting.
  return d.toLocaleString(undefined, {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
}

function formatDateOnly(value) {
  if (!value) return "-";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function fmt(value) {
  const n = Number(value ?? 0);

  if (!Number.isFinite(n)) {
    return "0.00";
  }

  return n.toLocaleString(undefined, TWO_DP);
}

function litres(value) {
  if (value == null || !Number.isFinite(Number(value))) {
    return "—";
  }

  return Number(value).toLocaleString(undefined, TWO_DP);
}

function select(id, rows, label = "name", blank = false) {
  const el = $(id);
  if (!el) return;
  el.innerHTML =
    (blank ? '<option value="">All vessels</option>' : "") +
    rows
      .filter((x) => x.is_active !== false)
      .map((x) => `<option value="${x.id}">${esc(x[label])}</option>`)
      .join("");
}
function vesselProjectName(vessel) {
  if (vessel.project_name) return vessel.project_name;
  const project = (projects || []).find((p) => Number(p.id) === Number(vessel.project_id));
  return project ? project.name : "";
}

// Builds <option>s for vessels grouped under an <optgroup> per project.
// optionFn(vessel) returns the <option> HTML for one vessel.
function groupedVesselOptions(rows, optionFn = (v) => `<option value="${v.id}" data-code="${esc(v.code || "")}">${esc(v.name)}</option>`) {
  const groups = new Map();
  rows.forEach((vessel) => {
    const name = vesselProjectName(vessel) || "No project";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(vessel);
  });
  return [...groups.entries()]
    .sort(([a], [b]) => {
      if (a === "No project") return 1;
      if (b === "No project") return -1;
      return a.localeCompare(b);
    })
    .map(([name, list]) =>
      `<optgroup label="${esc(name)}">${list
        .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }))
        .map(optionFn)
        .join("")}</optgroup>`)
    .join("");
}

// Fills a vessel <select> with project-grouped options.
function vesselSelect(id, rows, placeholder = "", { activeOnly = true } = {}) {
  const el = $(id);
  if (!el) return;
  const list = activeOnly ? rows.filter((x) => x.is_active !== false) : rows;
  el.setAttribute("data-vessel-select", "");
  if (typeof enhanceVesselSelect === "function") enhanceVesselSelect(el);
  el.innerHTML =
    (placeholder ? `<option value="">${esc(placeholder)}</option>` : "") +
    groupedVesselOptions(list);
}
function params(data) {
  const q = new URLSearchParams();
  Object.entries(data).forEach(([k, v]) => {
    if (v !== "" && v != null) q.append(k, v);
  });
  return q.toString();
}
// Quantities take at most two decimals: a third one can't be typed (or
// pasted) into a number box. A stored value that already has more decimals
// stays editable, so nothing is rounded without the user seeing it.
const decimalsOf = (text) => (/[.,](\d*)$/.exec(String(text ?? "")) || [, ""])[1].length;

document.addEventListener("focusin", (event) => {
  const el = event.target;
  if (el.matches?.('input[type="number"]')) el.dataset.lastValue = el.value;
});

document.addEventListener("input", (event) => {
  const el = event.target;
  if (!el.matches?.('input[type="number"]')) return;
  const previous = el.dataset.lastValue ?? el.defaultValue ?? "";
  const allowed = Math.max(2, decimalsOf(previous));
  if (decimalsOf(el.value) > allowed) {
    event.stopImmediatePropagation();
    el.value = previous;
    message("Quantities take at most two decimal places.", "warn");
    return;
  }
  el.dataset.lastValue = el.value;
}, true);

// Master lists scroll inside their own box and have a filter box above them,
// so a long list (hundreds of vessels, thousands of engines) stays usable.
const MASTER_FILTER_HINTS = {
  projectsList: "Filter projects by name, code or description",
  sitesList: "Filter sites by name, code or project",
  vesselTypesList: "Filter vessel types",
  lubricantTypesList: "Filter lubricants",
  vesselsList: "Filter vessels by name, code, project, site or type",
  equipmentList: "Filter equipment by name, vessel, type or code",
};

function ensureMasterFilter(id) {
  if ($(`${id}Filter`)) return;
  const wrap = document.createElement("div");
  wrap.className = "master-filter";
  wrap.innerHTML = `<input id="${id}Filter" type="search" autocomplete="off"
      placeholder="${esc(MASTER_FILTER_HINTS[id])}" aria-label="${esc(MASTER_FILTER_HINTS[id])}"
      oninput="applyMasterFilter('${id}')" />
    <span id="${id}FilterCount" class="master-filter-count" aria-live="polite"></span>`;
  $(id).before(wrap);
}

// Shows only the rows containing every typed word (any order, any case).
function applyMasterFilter(id) {
  const input = $(`${id}Filter`);
  const tbody = $(id)?.querySelector("tbody");
  if (!input || !tbody) return;
  const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  tbody.querySelector(".master-filter-empty")?.remove();
  const rows = [...tbody.rows].filter((row) => !row.querySelector("td.muted[colspan]"));
  let shown = 0;
  rows.forEach((row) => {
    const text = row.textContent.toLowerCase();
    const match = words.every((word) => text.includes(word));
    row.hidden = !match;
    if (match) shown += 1;
  });
  if (words.length && rows.length && !shown) {
    const cols = tbody.closest("table").tHead.rows[0].cells.length;
    tbody.insertAdjacentHTML("beforeend",
      `<tr class="master-filter-empty"><td colspan="${cols}" class="muted">No matches for "${esc(input.value.trim())}".</td></tr>`);
  }
  $(`${id}FilterCount`).textContent = words.length
    ? `${shown} of ${rows.length} shown`
    : `${rows.length} in total`;
}

function table(id, heads, rows) {
  const isMasterTable = MASTER_FILTER_HINTS[id] !== undefined;
  // Columns whose header carries a unit, e.g. "Received (L)", hold numbers
  // and are right-aligned.
  const numeric = heads.map((head) => /\((L|m|m³|hr|L\/hr|hrs?)\)\s*$/i.test(String(head)));
  const th = (head, i) => `<th${numeric[i] ? ' class="num"' : ""}>${head}</th>`;
  const td = (cell, i) => `<td${numeric[i] ? ' class="num"' : ""}>${cell ?? ""}</td>`;
  $(id).innerHTML =
    `${isMasterTable ? '<div class="master-table-scroll">' : ""}<table><thead><tr>${heads.map(th).join("")}</tr></thead><tbody>${rows.length ? rows.map((r) => `<tr>${r.map(td).join("")}</tr>`).join("") : `<tr><td colspan="${heads.length}" class="muted">Nothing to show yet.</td></tr>`}</tbody></table>${isMasterTable ? "</div>" : ""}`;

  if (isMasterTable && rows.length > 7) {
    const scroll = $(id).querySelector(".master-table-scroll");
    const renderedTable = scroll?.querySelector("table");
    const renderedRows = renderedTable?.tBodies[0]?.rows;

    if (scroll && renderedTable && renderedRows) {
      const headerHeight = renderedTable.tHead?.getBoundingClientRect().height || 0;
      const rowsHeight = Array.from(renderedRows)
        .slice(0, 7)
        .reduce((height, row) => height + row.getBoundingClientRect().height, 0);
      if (headerHeight > 0 && rowsHeight > 0) {
        scroll.style.maxHeight = `${Math.ceil(headerHeight + rowsHeight)}px`;
      }
    }
  }
  if (isMasterTable) {
    ensureMasterFilter(id);
    applyMasterFilter(id);
  }
}
