"use strict";
const $ = (id) => document.getElementById(id),
  // Local calendar date (YYYY-MM-DD). toISOString() would give the UTC date,
  // which is still "yesterday" in India until 05:30.
  isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
  today = () => isoDate(new Date()),
  n = (v) => Number(v || 0),
  f = (v) =>
    v == null
      ? "—"
      : n(v).toLocaleString(undefined, { maximumFractionDigits: 3 });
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
        const value = field.value ?? "";
        const required = field.required ? " required" : "";
        let control;
        if (field.type === "select") {
          control = `<select id="${id}" name="${esc(field.name)}"${required}>${(field.options || [])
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
  if (r.status === 401) {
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

  return d.toLocaleString();
}

function formatDateOnly(value) {
  if (!value) return "-";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function fmt(value) {
  const n = Number(value ?? 0);

  if (!Number.isFinite(n)) {
    return "0.000";
  }

  return n.toFixed(3);
}

function litres(value) {
  if (value == null || !Number.isFinite(Number(value))) {
    return "—";
  }

  return Math.round(Number(value)).toLocaleString();
}

function formatDateTime(value) {
  if (!value) return "-";

  const d = new Date(value);

  if (Number.isNaN(d.getTime())) {
    return value;
  }

  return d.toLocaleString();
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
function groupedVesselOptions(rows, optionFn = (v) => `<option value="${v.id}">${esc(v.name)}</option>`) {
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
function table(id, heads, rows) {
  const isMasterTable = [
    "projectsList",
    "sitesList",
    "vesselsList",
    "equipmentList",
  ].includes(id);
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
}
async function login() {
  try {
    const r = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username: $("loginUser").value,
        password: $("loginPass").value,
      }),
    });
    sessionStorage.setItem("insitefuel.session", r.session_token);
    await init();
  } catch (e) {
    $("loginMsg").textContent = e.message;
  }
}
function showLogin() {
  $("appWrap").classList.add("hidden");
  $("loginWrap").classList.remove("hidden");
}
async function logout() {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } finally {
    sessionStorage.removeItem("insitefuel.session");
    showLogin();
  }
}

function updateOpeningFuelPermission() {
  const openingFuel = $("openingFuel");

  if (!openingFuel) return;

  openingFuel.readOnly = true;
}

async function init() {
  me = await api("/api/auth/me");
  $("loginWrap").classList.add("hidden");
  $("appWrap").classList.remove("hidden");
  // Role-based visibility is driven by CSS rules keyed on this attribute, so
  // it also applies to HTML rendered later (tables, dialogs, buttons).
  document.body.dataset.role = me.role;
  const displayName = me.full_name || me.username;
  $("userName").textContent = displayName;
  $("userRole").textContent = ROLE_LABELS[me.role] || me.role;
  $("userRole").className = `role-badge role-${me.role}`;
  $("userAvatar").textContent = initials(displayName);
  $("topUserAvatar").textContent = initials(displayName);
  $("topUserAvatarLg").textContent = initials(displayName);
  $("topUserName").textContent = displayName;
  $("topUserFullName").textContent = displayName;
  $("topUserRole").textContent = ROLE_LABELS[me.role] || me.role;
  $("topUserRole").className = `role-badge role-${me.role}`;
  updateOpeningFuelPermission();
  const requestedPage = pageFromHash();
  showPage("shift", { load: false, history: "none" });
  await Promise.all([loadMaster(), loadUserNames()]);
  ["shiftDate", "productionDate", "soundingDate", "dashTo", "transferDate", "adminShiftFrom", "adminShiftTo", "shiftArchiveFrom", "shiftArchiveTo"].forEach(
    (id) => ($(id).value = today()),
  );
  if ($("issueDate")) $("issueDate").value = today();
  $("transferReportFrom").value = isoDate(new Date(Date.now() - 29 * 864e5));
  $("transferReportTo").value = today();
  $("issueReportFrom").value = isoDate(new Date(Date.now() - 29 * 864e5));
  $("issueReportTo").value = today();
  $("shiftFuelReportFrom").value = isoDate(new Date(Date.now() - 29 * 864e5));
  $("shiftFuelReportTo").value = today();
  if ($("chartFrom")) {
    $("chartFrom").value = isoDate(new Date(Date.now() - 29 * 864e5));
  }

  if ($("chartTo")) {
    $("chartTo").value = today();
  }

  if ($("chartVesselChecks")) {
    renderChartVessels();
  }

  $("dashFrom").value = isoDate(new Date(Date.now() - 29 * 864e5));

  await refreshShiftEquipment();
  updateShiftFormForVessel();
  await refreshTransferShifts();
  if (requestedPage && requestedPage !== "shift" && canAccessPage(requestedPage)) {
    await showPage(requestedPage, { history: "replace" });
  } else {
    setPageHash("shift", "replace");
  }
}

function clearShiftProductionFields() {
  $("advancementM").value = "";
  $("dredgingHours").value = "";
}

function populateShiftProductionFields() {
  updateOpeningFuelPermission();

  if (!activeShift) {
    clearShiftProductionFields();
    return;
  }

  $("advancementM").value =
    activeShift.advancement_m == null ? "" : String(activeShift.advancement_m);
  $("dredgingHours").value =
    activeShift.dredging_hours == null ? "" : String(activeShift.dredging_hours);
}

function toggleManualFuelSource() {
  const selectEl = $("receiptSourceSelect");
  const wrap = $("manualFuelSourceWrap");
  const manual = $("receiptSourceManual");

  const isManual = selectEl.value === "__MANUAL__";

  wrap.classList.toggle("hidden", !isManual);

  if (!isManual) {
    manual.value = "";
  }
}

function populateFuelSources() {
  const sel = $("receiptSourceSelect");
  if (!sel) return;

  sel.innerHTML =
    '<option value="">Select source</option>' +
    groupedVesselOptions(
      vessels
        .filter((v) => v.is_active !== false)
        .filter((v) => v.type == "Tanker"),
      (v) => `<option value="vessel:${v.id}">${esc(v.name)}</option>`,
    ) +
    '<option value="__MANUAL__">Other / Manual</option>';

  toggleManualFuelSource();
}

async function loadMaster() {
  [projects, sites, vessels, equipment, vesselTypes] = await Promise.all([
    api("/api/projects"),
    api("/api/sites"),
    api("/api/vessels"),
    api("/api/equipment"),
    api("/api/vessel-types"),
  ]);

  // Existing application dropdowns
  vesselSelect("shiftVessel", vessels, "Select a vessel");
  vesselSelect("transferFrom", vessels);
  vesselSelect("transferTo", vessels);
  vesselSelect("issueSourceVessel", vessels, "Select source vessel");
  vesselSelect("transferReportVessel", vessels, "All vessels", { activeOnly: false });
  vesselSelect("issueReportVessel", vessels, "All vessels", { activeOnly: false });
  vesselSelect("shiftFuelReportVessel", vessels, "All vessels");
  populateFuelSources();
  vesselSelect("productionVessel", vessels);
  vesselSelect("soundingVessel", vessels);
  vesselSelect("adminShiftVessel", vessels, "All vessels", { activeOnly: false });
  vesselSelect("dashVessel", vessels, "All vessels");
  $("dashProject").innerHTML = '<option value="">All projects</option>' +
    projects
      .filter((project) => project.is_active !== false)
      .map((project) => `<option value="${project.id}">${esc(project.name)}</option>`)
      .join("");
  select("productionProject", projects);

  // Masters dropdowns
  select("masterVesselProject", projects);
  vesselSelect("masterEquipmentVessel", vessels);
  vesselSelect("masterThresholdVessel", vessels);

  renderMasters();
  renderChartVessels();
  renderShiftArchiveVessels();
}

async function createProject() {
  try {
    const name = $("masterProjectName").value.trim();
    const code = $("masterProjectCode").value.trim();

    if (!name) {
      throw Error("Project name is required.");
    }

    if (!code) {
      throw Error("Project code is required.");
    }

    await api("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name,
        code,
      }),
    });

    $("masterProjectName").value = "";
    $("masterProjectCode").value = "";

    message("Project created successfully.", "success");

    await loadMaster();

  } catch (e) {
    message(e.message, "error");
  }
}
async function createVessel() {
  try {
    const name = $("masterVesselName").value.trim();
    const vesselType = $("masterVesselType").value.trim();
    const projectId = n($("masterVesselProject").value);

    if (!name) {
      throw Error("Vessel name is required.");
    }

    if (!vesselType) {
      throw Error("Vessel type is required.");
    }

    if (!projectId) {
      throw Error("Select a project.");
    }

    await api("/api/vessels", {
      method: "POST",
      body: JSON.stringify({
        name,
        vessel_type: vesselType,
        project_id: projectId,
      }),
    });

    $("masterVesselName").value = "";
    $("masterVesselType").value = "";

    message("Vessel created successfully.", "success");

    await loadMaster();

  } catch (e) {
    message(e.message, "error");
  }
}
async function createEquipment() {
  try {
    const name = $("masterEquipmentName").value.trim();
    const equipmentType = $("masterEquipmentType").value;
    const code = $("masterEquipmentCode").value.trim();
    const vesselId = n($("masterEquipmentVessel").value);

    if (!name) {
      throw Error("Equipment name is required.");
    }

    if (!equipmentType) {
      throw Error("Select an equipment type.");
    }

    if (!code) {
      throw Error("Equipment code is required.");
    }

    if (!vesselId) {
      throw Error("Select a vessel.");
    }

    await api("/api/equipment", {
      method: "POST",
      body: JSON.stringify({
        name,
        equipment_type: equipmentType,
        code,
        vessel_id: vesselId,
      }),
    });

    $("masterEquipmentName").value = "";
    $("masterEquipmentCode").value = "";

    message("Equipment created successfully.", "success");

    await loadMaster();

  } catch (e) {
    message(e.message, "error");
  }
}

async function updateVesselThreshold() {
  try {
    const vesselId = n($("masterThresholdVessel").value);
    const value = n($("masterThresholdValue").value);

    if (!vesselId) {
      throw Error("Select a vessel.");
    }

    if (value < 0) {
      throw Error("Threshold cannot be negative.");
    }

    await api(`/api/vessels/${vesselId}/threshold`, {
      method: "PUT",
      body: JSON.stringify({
        fuel_threshold_litres: value,
      }),
    });

    message("Fuel threshold updated.", "success");

    await loadMaster();

  } catch (e) {
    message(e.message, "error");
  }
}

// Loads the shift for the selected vessel, date and shift name. If it does
// not exist yet, asks before creating it (opening fuel is carried forward).
async function openShift() {
  try {
    if (!$("shiftVessel").value) {
      throw Error("Select a vessel before loading a shift.");
    }
    const body = {
      vessel_id: n($("shiftVessel").value),
      shift_date: $("shiftDate").value,
      shift_name: $("shiftName").value,
    };
    let s;
    try {
      s = await api(`/api/fuel/shift?${params(body)}`);
    } catch (e) {
      if (e.status !== 404) throw e;
      const label = `${vesselNameById(body.vessel_id)} · ${formatDateOnly(body.shift_date)} · ${statusLabel(body.shift_name)}`;
      const create = await uiConfirm(
        `${label} has not been started.\nStart it now? Its opening fuel is carried forward from the previous shift.`,
        { title: "Start this shift?", confirmLabel: "Start shift" },
      );
      if (!create) return;
      s = await api("/api/fuel/shift/open", { method: "POST", body: JSON.stringify(body) });
      message(`Started ${label}.`, "success");
    }
    await showLoadedShift(s);
  } catch (e) {
    message(e.message, "error");
  }
}

async function showLoadedShift(s) {
  activeShift = s;
  $("shiftVessel").value = String(s.vessel_id);
  $("shiftDate").value = String(s.shift_date).slice(0, 10);
  $("shiftName").value = s.shift_name;
  setEngineRowsShiftDate(s.shift_date);
  $("openingFuel").value = s.opening_fuel;
  populateShiftProductionFields();
  updateOpeningFuelPermission();
  updateShiftFormForVessel();
  renderShiftSummary(s);

  await loadShiftReport();
  await loadShiftAttachments();
}

// The shift that follows ``latest`` in the chain MORNING -> EVENING -> next day.
function followingShift(latest) {
  if (latest.shift_name === "EVENING") {
    const next = new Date(`${String(latest.shift_date).slice(0, 10)}T00:00:00`);
    next.setDate(next.getDate() + 1);
    return { shift_date: isoDate(next), shift_name: "MORNING" };
  }
  return { shift_date: String(latest.shift_date).slice(0, 10), shift_name: "EVENING" };
}

// Opens the vessel's open shift, or starts the one after its latest closed
// shift. This is the normal way to begin work, so nobody has to work out the
// next date and shift name by hand.
async function startNextShift() {
  try {
    const vesselId = n($("shiftVessel").value);
    if (!vesselId) throw Error("Select a vessel first.");
    const rows = await api("/api/fuel/latest-shifts");
    const latest = rows.find((row) => Number(row.vessel_id) === vesselId);
    if (!latest?.shift_id) {
      updateShiftFormForVessel(rows);
      throw Error(
        isManager()
          ? "This vessel has no shifts yet. Use “Set initial opening” to create its first shift."
          : "This vessel has no shifts yet. Ask a Manager or Administrator to set its initial opening fuel.",
      );
    }
    if (latest.shift_status === "OPEN") {
      await showLoadedShift(await api(`/api/fuel/shift?${params({ vessel_id: vesselId, shift_date: latest.shift_date, shift_name: latest.shift_name })}`));
      return;
    }
    const next = followingShift(latest);
    if (next.shift_date > today()) {
      throw Error(`The next shift (${statusLabel(next.shift_name)}, ${formatDateOnly(next.shift_date)}) is in the future. The latest shift is closed.`);
    }
    const label = `${vesselNameById(vesselId)} · ${formatDateOnly(next.shift_date)} · ${statusLabel(next.shift_name)}`;
    if (!(await uiConfirm(`Start ${label}?\nOpening fuel is carried forward from the previous shift.`, { title: "Start next shift", confirmLabel: "Start shift" }))) return;
    const s = await api("/api/fuel/shift/open", {
      method: "POST",
      body: JSON.stringify({ vessel_id: vesselId, ...next }),
    });
    message(`Started ${label}.`, "success");
    await showLoadedShift(s);
  } catch (e) {
    message(e.message, "error");
  }
}

// Whether a vessel's shifts need advancement and dredging hours before they
// close. Mirrors the server: the type's own setting, else the type named
// "Dredger" (the rule before the setting existed).
function vesselNeedsDredgingData(vessel) {
  if (!vessel) return false;
  const type = vesselTypes.find((t) => t.name === vessel.vessel_type);
  return type ? Boolean(type.requires_dredging_data) : vessel.vessel_type === "Dredger";
}

// Dredger-only fields, and "Set initial opening" only for a vessel with no
// shifts yet. ``latestRows`` (from /latest-shifts) is optional.
async function updateShiftFormForVessel(latestRows = null) {
  const vessel = vessels.find((v) => Number(v.id) === n($("shiftVessel").value));
  const isDredger = vesselNeedsDredgingData(vessel);
  document.querySelectorAll("#shift .dredger-field").forEach((el) => el.classList.toggle("hidden", !isDredger));
  const button = $("initialOpeningButton");
  if (!vessel) {
    button.classList.add("hidden");
    return;
  }
  try {
    const rows = latestRows || await api("/api/fuel/latest-shifts");
    const row = rows.find((item) => Number(item.vessel_id) === Number(vessel.id));
    button.classList.toggle("hidden", Boolean(row?.shift_id));
  } catch (_) {
    button.classList.add("hidden");
  }
}

let latestOpenShiftRows = [];

async function openLatestOpenShiftPicker() {
  const modal = $("latestShiftModal");
  modal.classList.remove("hidden");
  $("latestShiftList").innerHTML = '<div class="latest-shift-row muted">Loading vessels…</div>';
  $("latestShiftSearch").value = "";
  try {
    latestOpenShiftRows = await api("/api/fuel/latest-shifts");
    renderLatestOpenShiftRows(latestOpenShiftRows);
    $("latestShiftSearch").focus();
  } catch (error) {
    $("latestShiftList").innerHTML = `<div class="latest-shift-row note note-err">${esc(error.message)}</div>`;
  }
}

function closeLatestOpenShiftPicker() {
  $("latestShiftModal").classList.add("hidden");
}

function filterLatestOpenShiftPicker() {
  const search = $("latestShiftSearch").value.trim().toLowerCase();
  renderLatestOpenShiftRows(latestOpenShiftRows.filter((row) =>
    `${row.vessel_name} ${row.shift_date || ""} ${row.shift_name || ""}`.toLowerCase().includes(search),
  ));
}

function renderLatestOpenShiftRows(rows) {
  const list = $("latestShiftList");
  if (!rows.length) {
    list.innerHTML = '<div class="latest-shift-row muted">No matching vessels.</div>';
    return;
  }
  list.innerHTML = rows.map((row) => {
    const shiftInfo = row.shift_id
      ? `${esc(row.shift_date)} · ${esc(String(row.shift_name || "").toLowerCase())} · ${esc(String(row.shift_status || "").toLowerCase())} shift #${row.shift_id}`
      : "No shifts found";
    const action = row.shift_id
      ? `<button class="btn btn-primary" type="button" onclick="loadLatestOpenShift(${Number(row.vessel_id)})">${row.shift_status === "OPEN" ? "Open" : "Load"}</button>`
      : '<span class="muted">—</span>';
    return `<div class="latest-shift-row"><div class="latest-shift-info"><strong>${esc(row.vessel_name)}</strong><span>${shiftInfo}</span></div>${action}</div>`;
  }).join("");
}

async function loadLatestOpenShift(vesselId) {
  const row = latestOpenShiftRows.find((item) => Number(item.vessel_id) === Number(vesselId));
  if (!row?.shift_id) return;
  $("shiftVessel").value = String(vesselId);
  $("shiftDate").value = row.shift_date;
  $("shiftName").value = row.shift_name;
  closeLatestOpenShiftPicker();
  await openShift();
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("latestShiftModal").classList.contains("hidden")) {
    closeLatestOpenShiftPicker();
  }
  if (event.key === "Escape" && !$("transferNoteModal").classList.contains("hidden")) {
    closeTransferNotePicker();
  }
});

async function establishInitialOpening() {
  try {
    if (!$("shiftVessel").value) {
      throw Error("Select a vessel before setting its initial opening fuel.");
    }
    const rawOpeningFuel = await uiPrompt(
      "Opening fuel (L)",
      $("openingFuel").value || "",
      {
        title: `Set starting fuel for ${vesselNameById($("shiftVessel").value)}`,
        type: "number",
        required: true,
        confirmLabel: "Set starting fuel",
        help: `Creates the first-ever Morning shift on ${$("shiftDate").value || "the selected date"}. Every later shift carries its balance forward from this figure.`,
      },
    );

    if (rawOpeningFuel === null) return;

    const openingFuel = Number(rawOpeningFuel);

    if (!Number.isFinite(openingFuel) || openingFuel < 0) {
      throw Error("Opening fuel must be a non-negative number.");
    }

    const s = await api("/api/fuel/shift/initial-opening", {
      method: "POST",
      body: JSON.stringify({
        vessel_id: n($("shiftVessel").value),
        shift_date: $("shiftDate").value,
        opening_fuel: openingFuel,
      }),
    });
    activeShift = s;
    setEngineRowsShiftDate(s.shift_date);
    $("openingFuel").value = s.opening_fuel;
    updateOpeningFuelPermission();
    message(`Initial opening created for shift #${s.id}.`, "success");

    await loadShiftReport();
    await loadShiftAttachments();
  } catch (e) {
    message(e.message, "error");
  }
}
function vesselNameById(id) {
  return vessels.find((v) => Number(v.id) === Number(id))?.name || `Vessel #${id}`;
}

// Summary bar under "Open or load shift": which shift is loaded, its status
// and balances. Also applies the "later shifts exist" lock for non-admins.
function renderShiftSummary(shift, balance = null) {
  const el = $("shiftState");
  if (!shift) {
    el.className = "shift-summary is-empty";
    el.textContent = "Select a vessel, date and shift, then open or load it.";
    applyShiftLock(null);
    return;
  }
  const item = (label, value, cls = "") =>
    `<div class="shift-summary-item ${cls}"><div class="shift-summary-label">${esc(label)}</div><div class="shift-summary-value">${value}</div></div>`;
  el.className = "shift-summary";
  el.innerHTML = [
    item("Shift", `${esc(vesselNameById(shift.vessel_id))} · ${esc(formatDateOnly(shift.shift_date))} · ${esc(shiftNameLabel(shift.shift_name))}`, "shift-summary-title"),
    item("Status", statusPill(shift.status)),
    item("Opening", `${litres(shift.opening_fuel)} L`),
    item("Current balance", `${litres(balance?.closing_fuel ?? shift.calculated_closing_fuel)} L`),
  ].join("");
  applyShiftLock(shift);
}

const LOCK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

// Entries that change fuel on a shift with later shifts would alter every
// later balance. Those are only possible from Shift Management (admin, with
// an impact preview), so the operator forms are locked with an explanation.
function applyShiftLock(shift) {
  const locked = Boolean(shift && shift.status === "OPEN" && shift.has_later_shift);
  const closed = Boolean(shift && shift.status === "CLOSED");
  const disableEntry = locked || closed;
  const banner = $("shiftLockBanner");
  $("closeShiftButton")?.classList.toggle("hidden", closed);
  $("shiftClosedNote")?.classList.toggle("hidden", !closed);
  ["receiptCard", "engineCard"].forEach((id) => {
    const card = $(id);
    card.classList.toggle("is-locked", disableEntry);
    card.querySelectorAll("input, select, textarea, button").forEach((el) => {
      if (disableEntry) {
        el.dataset.lockDisabled = "1";
        el.disabled = true;
      } else if (el.dataset.lockDisabled) {
        delete el.dataset.lockDisabled;
        el.disabled = false;
      }
    });
  });
  $("changeOpeningFuelButton").disabled = disableEntry;
  banner.classList.toggle("hidden", !disableEntry);
  if (!disableEntry) {
    banner.innerHTML = "";
    return;
  }
  if (closed) {
    banner.innerHTML = `${LOCK_ICON}<div>
      <strong>This shift is closed</strong>
      Its fuel entries can no longer be changed here.
      ${isAdmin()
        ? `To correct something, reopen it from <button type="button" class="btn-link" onclick="openShiftInManagement(${shift.id})">Shift management</button>.`
        : "If something needs correcting, ask an administrator to reopen it."}
    </div>`;
    return;
  }
  const next = shift.next_shift_label ? ` (next: ${esc(shift.next_shift_label)})` : "";
  banner.innerHTML = `${LOCK_ICON}<div>
      <strong>Fuel entries are locked for this shift</strong>
      Later shifts already exist for this vessel${next}. Recording fuel or engine use here would change their opening and closing balances.
      ${isAdmin()
        ? `Make the change from <button type="button" class="btn-link" onclick="openShiftInManagement(${shift.id})">Shift management</button>, which shows the effect on later shifts before saving.`
        : "Ask an administrator to make the correction from Shift management. Attachments and shift data can still be updated."}
    </div>`;
}

async function openShiftInManagement(shiftId) {
  await showPage("adminShifts", { load: false });
  await viewAdminShift(shiftId);
}

async function refreshShiftEquipment() {
  activeShift = undefined;
  resetEngineRows();
  $("shiftReport").innerHTML = "";
  $("attachmentList").innerHTML = "";
  clearShiftProductionFields();
  renderShiftSummary(null);
  renderCloseChecklist([]);
}

// What closing the open shift still needs, from the same rules the server
// applies on close, so problems show before the Close button is pressed.
function renderCloseChecklist(checks) {
  const el = $("closeChecklist");
  if (!el) return;
  el.classList.toggle("hidden", !checks.length);
  if (!checks.length) {
    el.innerHTML = "";
    return;
  }
  const missing = checks.filter((c) => !c.ok).length;
  el.innerHTML = `<div class="close-checklist-head">${missing
    ? `Before closing: ${missing} item${missing === 1 ? "" : "s"} to complete`
    : "Ready to close"}</div>
    <ul>${checks.map((c) => `<li class="${c.ok ? "is-ok" : "is-missing"}">
      <span class="close-check-mark" aria-hidden="true">${c.ok ? "✓" : "!"}</span>
      <span><strong>${esc(c.label)}</strong>${c.detail ? ` <span class="muted">${esc(c.detail)}</span>` : ""}</span>
      <span class="sr-only">${c.ok ? "done" : "missing"}</span>
    </li>`).join("")}</ul>`;
}
async function loadShiftReport() {
  try {
    if (!activeShift) return;

    const r = await api(`/api/fuel/shift/${activeShift.id}/report`);
    activeShift = r.shift;
    populateShiftProductionFields();

    const b = r.balance;
    const transactions = r.transactions || [];
    const engineEvents = await api(`/api/engine/events?shift_id=${activeShift.id}`);
    const engineEventById = new Map(engineEvents.map((event) => [Number(event.id), event]));
    shiftEntryCache = { transactions, engineEventById };
    const equipmentNameById = new Map(equipment.map((item) => [Number(item.id), item.name]));

    table(
      "shiftReport",
      [
        "Opening",
        "Received",
        "Transfer in",
        "Engine use",
        "Transfer out",
        "Issued out",
        "Adjustments",
        "Advancement",
        "Dredging hours",
        "Closing",
      ],
      [
        [
          litres(b.opening_fuel),
          litres(b.received_fuel),
          litres(b.transfer_in),
          litres(b.engine_consumption),
          litres(b.transfer_out),
          litres(b.issue_out),
          `${litres(b.adjustment_in)} / ${litres(b.adjustment_out)}`,
          activeShift.advancement_m == null ? "—" : f(activeShift.advancement_m),
          activeShift.dredging_hours == null ? "—" : f(activeShift.dredging_hours),
          litres(b.closing_fuel),
        ],
      ],
    );

    renderShiftSummary(activeShift, b);
    renderCloseChecklist(r.close_checks || []);

    const reversedIds = reversedLedgerIds(transactions);
    const eventRows = transactions.map((t) => {
      let details = "-";

      if (
        t.transaction_type === "ENGINE_CONSUMPTION" &&
        t.reference_type === "ENGINE_EVENT"
      ) {
        const engineEvent = engineEventById.get(Number(t.reference_id));
        const engineName = equipmentNameById.get(Number(engineEvent?.equipment_id)) || engineEvent?.engine_type;
        details = engineName
          ? `${esc(engineName)} · Engine Event #${t.reference_id}`
          : `Engine Event #${t.reference_id}`;
      } else if (t.transaction_type === "RECEIPT") {
        details = t.fuel_source || "Fuel Receipt";
      } else if (t.transaction_type === "TRANSFER_IN") {
        details = "Transfer In";
      } else if (t.transaction_type === "TRANSFER_OUT") {
        details = t.counterparty_vessel_name
          ? `Transfer Out · to ${esc(t.counterparty_vessel_name)}`
          : "Transfer Out";
      } else if (t.transaction_type === "ISSUE_OUT") {
        details = "Issue to untracked vessel";
      } else if (t.transaction_type === "ADJUSTMENT") {
        details =
          t.adjustment_direction === "IN" ? "Adjustment In" : "Adjustment Out";
      }

      // Corrections and voids leave reversal rows; say so instead of
      // showing them as ordinary transfers.
      const ledgerNote = {
        TRANSFER_VOID_REVERSAL: "Reversal · transfer voided",
        TRANSFER_CORRECTION_REVERSAL: "Reversal · transfer corrected",
        TRANSFER_CORRECTION: "Corrected entry",
        BALANCE_NEUTRAL_TRANSFER: "Report only · balance unchanged",
      }[t.reference_type];
      if (ledgerNote) details = `${details} · ${ledgerNote}`;
      const ledgerState = ledgerRowNote(t, reversedIds);
      if (ledgerState) details = `${details} · ${ledgerState}`;
      const inEffect = isLedgerRowInEffect(t, reversedIds);
      const type = TX_TYPE_LABELS[t.transaction_type] || humanizeKey(t.transaction_type);
      const isEngineEvent = t.transaction_type === "ENGINE_CONSUMPTION" && t.reference_type === "ENGINE_EVENT";
      const operatorRemark = isEngineEvent
        ? engineEventById.get(Number(t.reference_id))?.remarks
        : t.remarks;

      const actions = [];
      if (!inEffect) {
        // Reversed rows and reversals are history; only the row in effect is corrected.
      } else if (isEngineEvent && canCorrectOwnEntry(engineEventById.get(Number(t.reference_id))?.created_by_user_id)) {
        actions.push(`<button class="btn btn-sm" type="button" onclick="editOwnEngineEvent(${Number(t.reference_id)})">Edit</button>`);
        actions.push(`<button class="btn btn-sm btn-danger" type="button" onclick="deleteOwnEngineEvent(${Number(t.reference_id)})">Delete</button>`);
      } else if (t.transaction_type === "RECEIPT" && !t.reference_type && canCorrectOwnEntry(t.created_by_user_id)) {
        actions.push(`<button class="btn btn-sm" type="button" onclick="editOwnReceipt(${Number(t.id)})">Edit</button>`);
      }

      return [
        formatDateTime(t.transaction_date),
        type,
        details,
        ledgerQuantity(t),
        esc(operatorRemark || "-"),
        actions.join(" "),
      ];
    });

    table(
      "shiftEvents",
      ["Time", "Type", "Details", "Quantity", "Remarks", ""],
      eventRows,
    );
  } catch (e) {
    message(e.message, "error");
  }
}
// ------------------------------------------------------------
// Correcting your own entries on the shift screen. Allowed while the shift is
// open and is the vessel's latest; anything else goes through an
// administrator in Shift management. The server enforces the same rule.
// ------------------------------------------------------------
let shiftEntryCache = { transactions: [], engineEventById: new Map() };

// The ledger is append-only: a corrected or deleted entry stays, cancelled by
// a reversal row that points at it (reverses_transaction_id).
function reversedLedgerIds(transactions) {
  return new Set(
    (transactions || [])
      .filter((row) => row.reverses_transaction_id != null)
      .map((row) => Number(row.reverses_transaction_id)),
  );
}

function isLedgerRowInEffect(row, reversedIds) {
  return row.reverses_transaction_id == null && !reversedIds.has(Number(row.id));
}

function ledgerRowNote(row, reversedIds) {
  if (row.reverses_transaction_id != null) return `Reversal of entry #${Number(row.reverses_transaction_id)}`;
  if (reversedIds.has(Number(row.id))) return `Entry #${Number(row.id)} · corrected, no longer counted`;
  return "";
}

function ledgerQuantity(row) {
  return row.reverses_transaction_id != null ? `−${litres(row.quantity)} L` : `${litres(row.quantity)} L`;
}

function canCorrectOwnEntry(createdByUserId) {
  return Boolean(
    activeShift &&
      activeShift.status === "OPEN" &&
      !activeShift.has_later_shift &&
      me &&
      Number(createdByUserId) === Number(me.id),
  );
}

async function editOwnReceipt(transactionId) {
  try {
    const t = shiftEntryCache.transactions.find((row) => Number(row.id) === Number(transactionId));
    if (!t) throw Error("Receipt not found. Refresh the shift and try again.");
    const form = await openDialog({
      title: "Correct fuel received",
      message: `Recorded ${formatDateTime(t.transaction_date)}: ${litres(t.quantity)} L.`,
      fields: [
        { name: "quantity", label: "Quantity (L)", type: "number", min: 0, step: "0.001", value: t.quantity, required: true,
          validate: (value) => (value > 0 ? "" : "Quantity must be greater than zero.") },
        { name: "fuel_source", label: "Source name", value: t.fuel_source || "" },
        { name: "remarks", label: "Remarks", type: "textarea", rows: 2, value: t.remarks || "" },
        { name: "reason", label: "Reason for the correction", type: "textarea", rows: 2, required: true },
      ],
      confirmLabel: "Save correction",
    });
    if (!form) return;
    await api(`/api/fuel/receipts/${t.id}/correct`, {
      method: "POST",
      body: JSON.stringify({
        quantity: form.quantity,
        source_vessel_id: t.source_vessel_id ?? null,
        fuel_source: form.fuel_source.trim() || null,
        remarks: form.remarks.trim() || null,
        reason: form.reason.trim(),
      }),
    });
    message("Receipt corrected.", "success");
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
  }
}

async function editOwnEngineEvent(eventId) {
  try {
    const event = shiftEntryCache.engineEventById.get(Number(eventId));
    if (!event) throw Error("Engine event not found. Refresh the shift and try again.");
    const form = await openDialog({
      title: `Correct engine run #${event.id}`,
      fields: [
        { name: "start", label: "Start", type: "datetime-local", value: adminDateTimeInput(event.start_time), required: true },
        { name: "stop", label: "Stop", type: "datetime-local", value: adminDateTimeInput(event.stop_time), required: true,
          validate: (value, values) => (new Date(value) > new Date(values.start) ? "" : "Stop must be after start.") },
        { name: "lph", label: "Rate (L/hr)", type: "number", min: 0, step: "0.001", value: event.lph_rate, required: true },
        { name: "consumption", label: "Consumption (L)", type: "number", min: 0, step: "0.001", value: "",
          help: "Leave empty to calculate it from the running time and rate." },
        { name: "remarks", label: "Remarks", type: "textarea", rows: 2, value: event.remarks || "" },
        { name: "reason", label: "Reason for the correction", type: "textarea", rows: 2, required: true },
      ],
      confirmLabel: "Save correction",
    });
    if (!form) return;
    await api(`/api/engine/shift/${activeShift.id}/events/${event.id}`, {
      method: "PUT",
      body: JSON.stringify({
        equipment_id: event.equipment_id,
        start_time: new Date(form.start).toISOString(),
        stop_time: new Date(form.stop).toISOString(),
        lph_rate: form.lph,
        consumption: form.consumption,
        remarks: form.remarks.trim() || null,
        reason: form.reason.trim(),
      }),
    });
    message(`Engine run #${event.id} corrected.`, "success");
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
  }
}

async function deleteOwnEngineEvent(eventId) {
  try {
    const reason = await uiPrompt("Reason for deleting this engine run:", "", {
      title: `Delete engine run #${eventId}`, required: true, confirmLabel: "Delete", danger: true,
    });
    if (reason === null) return;
    await api(`/api/engine/shift/${activeShift.id}/events/${eventId}`, {
      method: "DELETE",
      body: JSON.stringify({ reason: reason.trim() }),
    });
    message(`Engine run #${eventId} deleted.`, "success");
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
  }
}

async function deleteOwnSounding(soundingId) {
  try {
    const reason = await uiPrompt("Reason for deleting this sounding:", "", {
      title: "Delete sounding", required: true, confirmLabel: "Delete", danger: true,
    });
    if (reason === null) return;
    await api(`/api/soundings/shift/${activeShift.id}/${soundingId}`, {
      method: "DELETE",
      body: JSON.stringify({ reason: reason.trim() }),
    });
    message("Sounding deleted.", "success");
    await loadShiftAttachments();
  } catch (e) {
    message(e.message, "error");
  }
}

// Manager/Administrator: add a fuel adjustment (IN or OUT) to the open shift,
// e.g. to match a physical sounding. Later corrections go through Shift
// management.
async function addAdjustment() {
  try {
    if (!activeShift) throw Error("Load a shift first.");
    if (activeShift.status !== "OPEN") throw Error("Adjustments can only be added to an open shift.");
    const form = await openDialog({
      title: "Add fuel adjustment",
      message: `${vesselNameById(activeShift.vessel_id)} · ${formatDateOnly(activeShift.shift_date)} · ${statusLabel(activeShift.shift_name)}`,
      fields: [
        { name: "direction", label: "Direction", type: "select", required: true, value: "IN",
          options: [["IN", "Add fuel (IN)"], ["OUT", "Remove fuel (OUT)"]] },
        { name: "quantity", label: "Quantity (L)", type: "number", min: 0, step: "0.001", required: true,
          validate: (value) => (value > 0 ? "" : "Quantity must be greater than zero.") },
        { name: "remarks", label: "Reason", type: "textarea", rows: 2, required: true,
          help: "Recorded in the ledger and the audit log." },
      ],
      confirmLabel: "Add adjustment",
    });
    if (!form) return;
    await api("/api/fuel/adjustment", {
      method: "POST",
      body: JSON.stringify({
        vessel_id: activeShift.vessel_id,
        shift_date: String(activeShift.shift_date).slice(0, 10),
        shift_name: activeShift.shift_name,
        transaction_type: "ADJUSTMENT",
        quantity: form.quantity,
        adjustment_direction: form.direction,
        remarks: form.remarks.trim(),
      }),
    });
    message("Adjustment added.", "success");
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
  }
}

async function changeOpeningFuel() {
  try {
    if (!activeShift) {
      throw Error("Open or load a shift first.");
    }

    if (activeShift.status !== "OPEN") {
      throw Error("Only an OPEN shift can be updated.");
    }

    const role = String(me?.role || "").trim().toUpperCase();

    if (!["MANAGER", "ADMIN"].includes(role)) {
      throw Error("Only a manager or administrator may edit opening fuel.");
    }

    const rawOpeningFuel = await uiPrompt(
      "New opening fuel (L):",
      String(activeShift.opening_fuel),
    );

    if (rawOpeningFuel === null) return;

    const openingFuel = Number(rawOpeningFuel);

    if (!Number.isFinite(openingFuel) || openingFuel < 0) {
      throw Error("Opening fuel must be a non-negative number.");
    }

    if (openingFuel === Number(activeShift.opening_fuel)) {
      message("Opening fuel was not changed.", "info");
      return;
    }

    const correctedShift = await api(
      `/api/fuel/shift/${activeShift.id}/opening`,
      {
        method: "PATCH",
        body: JSON.stringify({
          opening_fuel: openingFuel,
          reason: "Opening fuel updated from shift data form.",
        }),
      },
    );

    activeShift = correctedShift;
    $("openingFuel").value = correctedShift.opening_fuel;
    updateOpeningFuelPermission();
    message("Opening fuel saved.", "success");
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
  }
}
async function saveShiftProductionData() {
  try {
    if (!activeShift) {
      throw Error("Open or load a shift first.");
    }

    if (activeShift.status !== "OPEN") {
      throw Error("Only an OPEN shift can be updated.");
    }

    const rawAdvancement = $("advancementM").value.trim();
    const rawDredgingHours = $("dredgingHours").value.trim();

    const advancement = rawAdvancement === "" ? null : Number(rawAdvancement);
    const dredgingHours = rawDredgingHours === "" ? null : Number(rawDredgingHours);

    if (advancement !== null && advancement < 0) {
      throw Error("Advancement cannot be negative.");
    }

    if (dredgingHours !== null && dredgingHours < 0) {
      throw Error("Dredging hours cannot be negative.");
    }

    const updatedShift = await api(
      `/api/fuel/shift/${activeShift.id}/production-data`,
      {
        method: "PUT",
        body: JSON.stringify({
          advancement_m: advancement,
          dredging_hours: dredgingHours,
        }),
      },
    );
    activeShift = updatedShift;

    message("Shift production data saved.", "success");
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
  }
}

async function addReceipt() {
  try {
    if (!activeShift) {
      throw Error("Open or load a shift first.");
    }

    const source = $("receiptSourceSelect").value;

    if (!source) {
      throw Error("Select where the fuel was received from.");
    }

    let fuelSource = null;
    let sourceVesselId = null;

    if (source === "__MANUAL__") {
      fuelSource = $("receiptSourceManual").value.trim();

      if (!fuelSource) {
        throw Error("Enter the manual fuel source.");
      }
    } else if (source.startsWith("vessel:")) {
      sourceVesselId = Number(source.split(":")[1]);

      const vessel = vessels.find((v) => Number(v.id) === sourceVesselId);

      fuelSource = vessel?.name || null;
    }

    const quantity = n($("receiptQty").value);

    if (quantity <= 0) {
      throw Error("Fuel received quantity must be greater than zero.");
    }

    await api("/api/fuel/receipt", {
      method: "POST",
      body: JSON.stringify({
        vessel_id: activeShift.vessel_id,
        shift_date: activeShift.shift_date,
        shift_name: activeShift.shift_name,
        transaction_type: "RECEIPT",
        quantity,
        fuel_source: fuelSource,
        source_vessel_id: sourceVesselId,
        remarks: $("receiptRemarks").value.trim() || null,
      }),
    });

    message("Fuel received recorded.", "success");

    $("receiptQty").value = "";
    $("receiptRemarks").value = "";
    $("receiptSourceSelect").value = "";
    $("receiptSourceManual").value = "";
    toggleManualFuelSource();

    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
  }
}
async function addEngine() {
  try {
    if (!activeShift) {
      throw Error("Open or load a shift first.");
    }

    const rows = [...$("engineRows").querySelectorAll(".engine-entry")];
    if (!rows.length) throw Error("Add at least one engine event row.");

    const events = rows.map((row, index) => {
      const field = (name) => row.querySelector(`[data-field="${name}"]`);
      const equipmentId = n(field("equipment").value);
      const startValue = field("start").value;
      const stopValue = field("stop").value;
      const consumption = n(field("consumption").value);

      if (!equipmentId) throw Error(`Row ${index + 1}: select equipment.`);
      if (!startValue || !stopValue) {
        throw Error(`Row ${index + 1}: enter both engine start and stop date/times.`);
      }
      if (consumption <= 0) {
        throw Error(`Row ${index + 1}: consumption must be greater than zero.`);
      }

      const start = new Date(startValue);
      const stop = new Date(stopValue);
      if (Number.isNaN(start.getTime()) || Number.isNaN(stop.getTime())) {
        throw Error(`Row ${index + 1}: invalid start or stop date/time.`);
      }
      if (stop <= start) {
        throw Error(`Row ${index + 1}: stop must be after start.`);
      }

      const hours = (stop - start) / 3600000;
      const lph = consumption / hours;
      return {
        element: row,
        payload: {
          equipment_id: equipmentId,
          shift_id: activeShift.id,
          start_time: start.toISOString(),
          stop_time: stop.toISOString(),
          lph_rate: Number(lph.toFixed(3)),
          consumption,
          remarks: field("remarks").value.trim() || null,
        },
      };
    });

    let saved = 0;
    const saveButton = $("saveEngineEventsButton");
    saveButton.disabled = true;
    try {
      for (const event of events) {
        try {
          await api("/api/engine/event", {
            method: "POST",
            body: JSON.stringify(event.payload),
          });
          event.element.remove();
          saved += 1;
        } catch (error) {
          if (saved) {
            message(
              `${saved} engine event${saved === 1 ? "" : "s"} saved. The remaining rows were not saved: ${error.message}`,
              "error",
            );
            await loadShiftReport();
            return;
          }
          throw error;
        }
      }
    } finally {
      saveButton.disabled = false;
    }

    message(`${saved} engine event${saved === 1 ? "" : "s"} recorded.`, "success");
    resetEngineRows();
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
  }
}

function addEngineRow() {
  const rowId = ++engineRowSequence;
  const shiftDate = activeShift?.shift_date || $("shiftDate").value;
  const vesselId = $("shiftVessel").value;
  const choices = equipment.filter(
    (item) =>
      String(item.vessel_id) === String(vesselId) &&
      item.is_active !== false,
  );
  const row = document.createElement("div");
  row.className = "engine-entry mt8";
  row.id = `engine-row-${rowId}`;
  row.innerHTML = `
    <div class="engine-entry-fields grid">
      <div>
        <label for="engine-equipment-${rowId}">Equipment</label>
        <select id="engine-equipment-${rowId}" data-field="equipment">
          ${choices.map((item) => `<option value="${item.id}">${esc(item.name)}</option>`).join("")}
        </select>
      </div>
      <div>
        <label for="engine-start-${rowId}">Start</label>
        <input id="engine-start-${rowId}" data-field="start" type="datetime-local" value="${esc(shiftDate)}T00:00" oninput="calculateEngineRate(${rowId})">
      </div>
      <div>
        <label for="engine-stop-${rowId}">Stop</label>
        <input id="engine-stop-${rowId}" data-field="stop" type="datetime-local" value="${esc(shiftDate)}T00:00" oninput="calculateEngineRate(${rowId})">
      </div>
      <div>
        <label for="engine-consumption-${rowId}">Consumption (L)</label>
        <input id="engine-consumption-${rowId}" data-field="consumption" type="number" min="0" step="0.001" oninput="calculateEngineRate(${rowId})">
      </div>
      <div>
        <label for="engine-rate-${rowId}">Calculated L/hr</label>
        <input id="engine-rate-${rowId}" data-field="rate" type="number" readonly>
      </div>
      <div>
        <label for="engine-remarks-${rowId}">Remarks</label>
        <input id="engine-remarks-${rowId}" data-field="remarks">
      </div>
      <span id="engine-calculation-${rowId}" class="note hidden engine-calculation"></span>
    </div>
    <button class="engine-row-remove" type="button" aria-label="Remove engine event row" title="Remove row" onclick="removeEngineRow(${rowId})">&times;</button>`;
  $("engineRows").appendChild(row);
  return row;
}

function resetEngineRows() {
  const rows = $("engineRows");
  if (!rows) return;
  rows.innerHTML = "";
  engineDefaultShiftDate = activeShift?.shift_date || $("shiftDate").value;
  addEngineRow();
}

function removeEngineRow(rowId) {
  const row = $(`engine-row-${rowId}`);
  if (row) row.remove();
  if (!$("engineRows").querySelector(".engine-entry")) addEngineRow();
}

function setEngineRowsShiftDate(date) {
  const previousDate = engineDefaultShiftDate;
  $("engineRows").querySelectorAll(".engine-entry").forEach((row) => {
    ["start", "stop"].forEach((fieldName) => {
      const field = row.querySelector(`[data-field="${fieldName}"]`);
      if (!field.value || field.value === `${previousDate}T00:00`) {
        field.value = `${date}T00:00`;
      }
    });
  });
  engineDefaultShiftDate = date;
}

function calculateEngineRate(rowId) {
  const row = $(`engine-row-${rowId}`);
  if (!row) return;
  const field = (name) => row.querySelector(`[data-field="${name}"]`);
  const startValue = field("start").value;
  const stopValue = field("stop").value;
  const consumption = n(field("consumption").value);
  const display = $(`engine-calculation-${rowId}`);
  const lphField = field("rate");

  if (!startValue || !stopValue || consumption <= 0) {
    lphField.value = "";
    display.classList.add("hidden");
    return;
  }

  const start = new Date(startValue);
  const stop = new Date(stopValue);

  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(stop.getTime()) ||
    stop <= start
  ) {
    lphField.value = "";
    display.classList.add("hidden");
    return;
  }

  const hours = (stop - start) / 3600000;
  const lph = consumption / hours;

  lphField.value = String(Math.round(lph));

  display.textContent = `Calculated ${hours.toFixed(2)} hours × ${Math.round(lph).toLocaleString()} L/hr`;

  display.classList.remove("hidden");
}

async function closeShift() {
  try {
    if (!activeShift) throw Error("Open or load a shift first.");
    await api(`/api/fuel/shift/${activeShift.id}/close`, { method: "POST" });
    message("Shift closed.", "success");
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
    // Something may have changed elsewhere (a sounding added on another
    // screen); refresh the checklist so it matches what the server said.
    if (activeShift) await loadShiftReport();
  }
}

async function getTransferShift(vesselId, shiftDate, shiftName) {
  return await api(
    `/api/fuel/shift?${params({
      vessel_id: vesselId,
      shift_date: shiftDate,
      shift_name: shiftName,
    })}`,
  );
}

async function getCurrentTransferShift(vesselId, shiftDate = today()) {
  // First check Morning.
  try {
    const morning = await getTransferShift(vesselId, shiftDate, "MORNING");

    if (morning && morning.status === "OPEN") {
      return morning;
    }
  } catch (e) {
    // Morning does not exist yet.
  }

  // Morning is closed or unavailable, so use Evening.
  try {
    const evening = await getTransferShift(vesselId, shiftDate, "EVENING");

    if (evening && evening.status === "OPEN") {
      return evening;
    }
  } catch (e) {
    // Evening does not exist yet.
  }

  throw new Error(
    shiftDate === today()
      ? `No open current shift found for vessel ${vesselId}.`
      : `No open shift found for vessel ${vesselId} on ${shiftDate}.`,
  );
}

async function refreshTransferShifts() {
  const requestId = ++transferShiftRequest;
  const fromVesselId = n($("transferFrom").value);
  const toVesselId = n($("transferTo").value);
  const transferDate = $("transferDate").value || today();
  const selectedShift = $("transferShift").value;
  const isHistorical = transferDate < today();
  const info = $("transferShiftInfo");

  transferShifts = null;

  if (!fromVesselId || !toVesselId) {
    info.textContent = "Select source and destination vessels to load shifts.";
    return null;
  }

  if (fromVesselId === toVesselId) {
    info.textContent = "Source and destination vessels must be different.";
    return null;
  }

  info.textContent = "Loading shifts...";

  try {
    const [fromShift, toShift] = selectedShift && !isHistorical
      ? await Promise.all([
          getTransferShift(fromVesselId, transferDate, selectedShift),
          getTransferShift(toVesselId, transferDate, selectedShift),
        ])
      : await Promise.all([
          getCurrentTransferShift(fromVesselId, transferDate),
          getCurrentTransferShift(toVesselId, transferDate),
        ]);

    if (requestId !== transferShiftRequest) return null;

    const selectedShiftLabel = selectedShift && !isHistorical
      ? `${selectedShift.toLowerCase()} shift`
      : "shift";
    const transferDateLabel = transferDate === today()
      ? "today"
      : `on ${transferDate}`;

    if (fromShift.status !== "OPEN") {
      throw Error(
        `Source vessel does not have an open ${selectedShiftLabel} ${transferDateLabel}.`,
      );
    }
    if (toShift.status !== "OPEN") {
      throw Error(
        `Destination vessel does not have an open ${selectedShiftLabel} ${transferDateLabel}.`,
      );
    }

    transferShifts = {
      fromVesselId,
      toVesselId,
      transferDate,
      fromShift,
      toShift,
    };
    info.textContent =
      `Source: ${fromShift.shift_name} (${fromShift.status})\n` +
      `Destination: ${toShift.shift_name} (${toShift.status})`;
    return transferShifts;
  } catch (e) {
    if (requestId === transferShiftRequest) {
      info.textContent = e.message;
    }
    return null;
  }
}


async function createTransfer() {
  try {
    const fromVesselId = n($("transferFrom").value);
    const toVesselId = n($("transferTo").value);
    const quantity = n($("transferQty").value);

    if (!fromVesselId) {
      throw Error("Select the source vessel.");
    }

    if (!toVesselId) {
      throw Error("Select the destination vessel.");
    }

    if (fromVesselId === toVesselId) {
      throw Error("Source and destination vessels must be different.");
    }

    if (quantity <= 0) {
      throw Error("Transfer quantity must be greater than zero.");
    }

    const shifts = await refreshTransferShifts();
    if (!shifts) throw Error("Unable to load shifts for the selected date.");

    const { fromShift, toShift, transferDate } = shifts;

    const r = await api("/api/transfers", {
      method: "POST",
      body: JSON.stringify({
        from_vessel_id: fromVesselId,
        from_shift_id: fromShift.id,

        to_vessel_id: toVesselId,
        to_shift_id: toShift.id,

        initiated_quantity: quantity,
  transfer_date: `${transferDate}T00:00:00.000Z`,
        notes: $("transferNotes").value.trim() || null,
      }),
    });

    message(`Transfer #${r.id} initiated.`, "success");

    $("transferQty").value = "";
    $("transferNotes").value = "";

    await loadTransfers();

  } catch (e) {
    message(e.message, "error");
  }
}


let transferRows = [];
const TRANSFER_AWAITING_APPROVAL = ["RECEIVING_CONFIRMED", "MANAGER_REVIEW"];

async function transferAction(id, action) {
  try {
    const transfer = transferRows.find((row) => row.id === id);
    const label = transfer
      ? `Transfer #${id}: ${chartVesselName(transfer.from_vessel_id)} → ${chartVesselName(transfer.to_vessel_id)}, ${litres(transfer.initiated_quantity)} L sent`
      : `Transfer #${id}`;
    let body = {};
    if (action === "receive") {
      const result = await openDialog({
        title: "Confirm fuel received",
        message: `${label}.\nEnter the quantity the receiving vessel actually got. Any difference is recorded as transfer loss. A manager then approves the transfer.`,
        fields: [{
          name: "qty", label: "Received quantity (L)", type: "number", min: 0, step: "0.001", required: true,
          value: transfer?.initiated_quantity ?? "",
          validate: (value) => (value < 0 ? "Quantity cannot be negative." : transfer && value > Number(transfer.initiated_quantity) ? "Received cannot be more than the quantity sent." : ""),
        }],
        confirmLabel: "Confirm received",
      });
      if (!result) return;
      body = { received_quantity: result.qty };
    }
    if (action === "approve" || action === "reject") {
      const approving = action === "approve";
      const result = await openDialog({
        title: approving ? "Approve transfer" : "Reject transfer",
        message: approving
          ? `${label}.\nApproving updates the fuel balances of both vessels.`
          : `${label}.\nRejected transfers do not change any fuel balance.`,
        fields: [{
          name: "remark", label: approving ? "Manager remark" : "Reason for rejection", type: "textarea",
          required: !approving, rows: 2,
        }],
        confirmLabel: approving ? "Approve" : "Reject",
        danger: !approving,
      });
      if (!result) return;
      body = { manager_remark: result.remark.trim() };
    }
    await api(`/api/transfers/${id}/${action}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    const done = { receive: "Receipt confirmed, awaiting approval", approve: "Transfer approved", reject: "Transfer rejected" };
    message(`${done[action] || "Updated"}: transfer #${id}.`, "success");
    await loadTransfers();
  } catch (e) {
    message(e.message, "error");
  }
}

async function loadTransfers() {
  transferRows = await api("/api/transfers");
  table(
    "transferList",
    ["#", "From", "To", "Shift date", "Sent (L)", "Received (L)", "Loss (L)", "Status", ""],
    transferRows.map((x) => {
      const actions = [];
      if (x.status === "INITIATED") {
        actions.push(`<button class="btn btn-sm btn-primary" onclick="transferAction(${x.id},'receive')">Confirm received</button>`);
      }
      if (TRANSFER_AWAITING_APPROVAL.includes(x.status) && isManager()) {
        actions.push(`<button class="btn btn-sm btn-success" onclick="transferAction(${x.id},'approve')">Approve</button>`);
        actions.push(`<button class="btn btn-sm btn-danger" onclick="transferAction(${x.id},'reject')">Reject</button>`);
      }
      return [
        `<span class="mono">${x.id}</span>`,
        esc(chartVesselName(x.from_vessel_id)),
        esc(chartVesselName(x.to_vessel_id)),
        formatDateOnly(x.shift_date),
        litres(x.initiated_quantity),
        litres(x.received_quantity),
        litres(x.loss_quantity),
        statusPill(x.status),
        actions.join(" "),
      ];
    }),
  );
}

function transferReportQuery() {
  const query = new URLSearchParams();
  const fromDate = $("transferReportFrom").value;
  const toDate = $("transferReportTo").value;
  const status = $("transferReportStatus").value;
  const vesselId = $("transferReportVessel").value;
  if (fromDate) query.set("from_date", fromDate);
  if (toDate) query.set("to_date", toDate);
  if (status) query.set("status", status);
  if (vesselId) query.set("vessel_id", vesselId);
  return query.toString();
}

async function loadTransferReport() {
  if (me?.role !== "ADMIN") throw Error("Only an administrator can view transfer reports.");
  const rows = await api(`/api/transfers/admin/report?${transferReportQuery()}`);
  $("transferReportStatusMessage").textContent = `${rows.length} transfer${rows.length === 1 ? "" : "s"} found.`;
  table("transferReportList", ["ID", "From", "To", "Shift date", "Initiated (L)", "Received (L)", "Loss (L)", "Status", "Notes", "Manager remark", "Actions"], rows.map((row) => [
    row.id, esc(row.from_vessel), esc(row.to_vessel), formatDateOnly(row.shift_date),
    litres(row.initiated_quantity), litres(row.received_quantity), litres(row.loss_quantity),
    statusPill(row.status), esc(row.notes || "—"), esc(row.manager_remark || "—"),
    [
      row.status === "BALANCES_UPDATED" && ["MISSING", "PARTIAL"].includes(row.ledger_state)
        ? `<button class="btn btn-sm" onclick="recordBalanceNeutralTransfer(${row.id})">Add to fuel transactions</button>`
        : "",
      !["REJECTED", "VOIDED"].includes(row.status)
        ? `<button class="btn btn-sm btn-danger" onclick="voidTransfer(${row.id}, loadTransferReport)">Void</button>`
        : "",
    ].join(" ") || "—",
  ]));
}

// Void a transfer: reverses its effect on both vessels and recalculates every
// later shift. Always shows the impact preview first.
async function voidTransfer(transferId, afterVoid = null) {
  try {
    if (!isAdmin()) throw Error("Only an administrator can void transfers.");
    const transfer = await api(`/api/transfers/${transferId}`);
    const summary =
      `Transfer #${transfer.id}: ${vesselNameById(transfer.from_vessel_id)} → ${vesselNameById(transfer.to_vessel_id)}, ` +
      `${litres(transfer.initiated_quantity)} L sent` +
      (transfer.received_quantity != null ? `, ${litres(transfer.received_quantity)} L received` : "") +
      ` · ${statusLabel(transfer.status)}`;
    const affectsBalances = transfer.status === "BALANCES_UPDATED";
    const form = await openDialog({
      title: "Void transfer",
      message: `${summary}\n\n${affectsBalances
        ? "Voiding gives the fuel back to the source vessel, takes it off the receiving vessel and recalculates every later shift of both vessels. The original entries stay in the ledger alongside the reversal."
        : "This transfer hasn't changed any balance yet, so voiding only cancels it."}`,
      fields: [{ name: "reason", label: "Reason for voiding", type: "textarea", required: true, rows: 2 }],
      confirmLabel: affectsBalances ? "Preview effect" : "Continue",
      danger: !affectsBalances,
    });
    if (!form) return;
    const reason = form.reason.trim();
    const voided = await confirmWithImpact({
      title: "Void transfer",
      url: `/api/transfers/admin/${transfer.id}/void`,
      body: { reason },
      intro: summary,
      reason,
      confirmLabel: "Void transfer",
      danger: true,
    });
    if (!voided) return;
    message(`Transfer #${transfer.id} voided${affectsBalances ? " and balances recalculated" : ""}.`, "success");
    if (afterVoid) await afterVoid();
    else if (adminSelectedShift) await viewAdminShift(adminSelectedShift.id, true);
  } catch (e) {
    message(e.message, "error");
  }
}

async function recordBalanceNeutralTransfer(transferId) {
  try {
    if (me?.role !== "ADMIN") throw Error("Only an administrator can record transfer transactions.");
    const reason = await uiPrompt("Reason for adding transfer entries without changing balances:", "Transfer already reflected in both vessels' opening balances");
    if (reason === null) return;
    if (!reason.trim()) throw Error("Enter a reason.");
    if (!await uiConfirm(`Add transfer #${transferId} to both vessels' fuel transactions for dashboard visibility?\n\nThis will not change either shift's opening or closing balance.`)) return;
    const result = await api(`/api/transfers/admin/${transferId}/record-balance-neutral-ledger`, {
      method: "POST",
      body: JSON.stringify({ reason: reason.trim() }),
    });
    message(result.created
      ? `Added ${result.created} transfer transaction entries. Shift balances were unchanged.`
      : "Transfer ledger entries are already recorded; balances are unchanged.", "success");
    await loadTransferReport();
  } catch (error) { message(error.message, "error"); }
}

async function exportTransferReport() {
  try {
    if (me?.role !== "ADMIN") throw Error("Only an administrator can export transfer reports.");
    const response = await fetch(`/api/transfers/admin/report.csv?${transferReportQuery()}`, {
      headers: { Authorization: `Bearer ${token()}` },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw Error(body?.detail || "Transfer export failed.");
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = "insitefuel_transfers.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (error) { message(error.message, "error"); }
}

function showTransferView(view) {
  if (["report", "issue-report"].includes(view) && me?.role !== "ADMIN") return;
  $("transferRegisterView").classList.toggle("hidden", view !== "register");
  $("transferIssuesView").classList.toggle("hidden", view !== "issues");
  $("transferReportView").classList.toggle("hidden", view !== "report");
  $("fuelIssueReportView").classList.toggle("hidden", view !== "issue-report");
  document.querySelectorAll("[data-transfer-view]").forEach((button) =>
    button.classList.toggle("active", button.dataset.transferView === view));
  if (view === "report") loadTransferReport().catch((error) => message(error.message, "error"));
  if (view === "issue-report") loadFuelIssueReport().catch((error) => message(error.message, "error"));
  if (view === "issues") loadFuelIssues().catch((error) => message(error.message, "error"));
}

function fuelIssueReportQuery() {
  const query = new URLSearchParams();
  const fromDate = $("issueReportFrom").value;
  const toDate = $("issueReportTo").value;
  const status = $("issueReportStatus").value;
  const vesselId = $("issueReportVessel").value;
  if (fromDate) query.set("from_date", fromDate);
  if (toDate) query.set("to_date", toDate);
  if (status) query.set("status", status);
  if (vesselId) query.set("vessel_id", vesselId);
  return query.toString();
}

async function loadFuelIssueReport() {
  if (me?.role !== "ADMIN") throw Error("Only an administrator can view fuel issue reports.");
  const rows = await api(`/api/issues/admin/report?${fuelIssueReportQuery()}`);
  const total = rows.reduce((sum, row) => sum + n(row.quantity), 0);
  $("issueReportStatusMessage").textContent = `${rows.length} issue${rows.length === 1 ? "" : "s"} found; ${litres(total)} L total.`;
  table("issueReportList", ["ID", "Source", "Shift date", "Shift", "Receiving vessel", "Quantity (L)", "Status", "Notes", "Reviewer remark"], rows.map((row) => [
    row.id, esc(row.source_vessel), formatDateOnly(row.shift_date), esc(row.shift),
    esc(row.receiving_vessel), litres(row.quantity), esc(row.status),
    esc(row.notes || "—"), esc(row.admin_remark || "—"),
  ]));
}

async function exportFuelIssueReport() {
  try {
    if (me?.role !== "ADMIN") throw Error("Only an administrator can export fuel issue reports.");
    const response = await fetch(`/api/issues/admin/report.csv?${fuelIssueReportQuery()}`, {
      headers: { Authorization: `Bearer ${token()}` },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw Error(body?.detail || "Fuel issue export failed.");
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = "insitefuel_issues.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (error) { message(error.message, "error"); }
}

async function resolveIssueShift() {
  const vesselId = n($("issueSourceVessel").value);
  const shiftDate = $("issueDate").value || today();
  if (!vesselId) throw Error("Select the source vessel.");
  const chosenShift = $("issueShift").value;
  const shift = chosenShift
    ? await getTransferShift(vesselId, shiftDate, chosenShift)
    : await getCurrentTransferShift(vesselId, shiftDate);
  if (shift.status !== "OPEN") throw Error("Select an open source shift.");
  return shift;
}

async function refreshIssueShift() {
  try {
    const shift = await resolveIssueShift();
    $("issueShiftInfo").textContent = `Issue will be recorded against ${shift.shift_name} shift #${shift.id} (${shift.shift_date}).`;
  } catch (error) {
    $("issueShiftInfo").textContent = error.message;
  }
}

async function createFuelIssue() {
  try {
    if (!me || !["OPERATOR", "MANAGER", "ADMIN"].includes(me.role)) {
      throw Error("You do not have permission to submit fuel issues.");
    }
    const shift = await resolveIssueShift();
    const receivingVessel = $("issueReceivingVessel").value.trim();
    const quantity = $("issueQuantity").value;
    if (!receivingVessel) throw Error("Enter the receiving vessel name.");
    if (!(Number(quantity) > 0)) throw Error("Quantity must be greater than zero.");
    await api("/api/issues", {
      method: "POST",
      body: JSON.stringify({
        vessel_id: n($("issueSourceVessel").value),
        shift_id: shift.id,
        receiving_vessel: receivingVessel,
        quantity: String(quantity),
        notes: $("issueNotes").value.trim() || null,
      }),
    });
    message("Issue submitted for administrator approval.", "success");
    $("issueReceivingVessel").value = "";
    $("issueQuantity").value = "";
    $("issueNotes").value = "";
    await loadFuelIssues();
  } catch (error) { message(error.message, "error"); }
}

let fuelIssueRows = [];

async function reviewFuelIssue(id, decision) {
  try {
    const issue = fuelIssueRows.find((row) => row.id === id);
    const summary = issue
      ? `${litres(issue.quantity)} L from ${chartVesselName(issue.vessel_id)} to ${issue.receiving_vessel}.`
      : `Fuel issue #${id}.`;
    if (decision === "reject") {
      const form = await openDialog({
        title: "Reject fuel issue",
        message: `${summary}\nRejected issues do not change any fuel balance.`,
        fields: [{ name: "remark", label: "Reason for rejection", type: "textarea", required: true, rows: 2 }],
        confirmLabel: "Reject issue",
        danger: true,
      });
      if (!form) return;
      await api(`/api/issues/${id}/reject`, {
        method: "POST",
        body: JSON.stringify({ admin_remark: form.remark.trim() }),
      });
      message("Fuel issue rejected.", "success");
    } else {
      const form = await openDialog({
        title: "Approve fuel issue",
        message: `${summary}\nApproving deducts this quantity from the source shift.`,
        fields: [{ name: "remark", label: "Reviewer remark", type: "textarea", rows: 2 }],
        confirmLabel: "Preview effect",
      });
      if (!form) return;
      const approved = await confirmWithImpact({
        title: "Approve fuel issue",
        url: `/api/issues/${id}/approve`,
        body: { admin_remark: form.remark.trim() || null, reconcile_downstream: true },
        intro: summary,
        confirmLabel: "Approve issue",
      });
      if (!approved) return;
      message("Fuel issue approved and balances recalculated.", "success");
    }
    await loadFuelIssues();
  } catch (error) { message(error.message, "error"); }
}

async function loadFuelIssues() {
  const rows = await api("/api/issues");
  fuelIssueRows = rows;
  table("fuelIssueList", ["#", "Source vessel", "Shift", "Receiving vessel", "Quantity (L)", "Notes", "Status", "Reviewer remark", ""], rows.map((row) => [
    `<span class="mono">${row.id}</span>`, esc(chartVesselName(row.vessel_id)), `<span class="mono">#${row.shift_id}</span>`,
    esc(row.receiving_vessel), litres(row.quantity), esc(row.notes || "—"),
    statusPill(row.status), esc(row.admin_remark || "—"),
    row.status === "PENDING" && isManager()
      ? `<button class="btn btn-sm btn-success" onclick="reviewFuelIssue(${row.id},'approve')">Approve</button> <button class="btn btn-sm btn-danger" onclick="reviewFuelIssue(${row.id},'reject')">Reject</button>`
      : "",
  ]));
}
async function saveProduction() {
  try {
    const r = await api("/api/production", {
      method: "POST",
      body: JSON.stringify({
        project_id: n($("productionProject").value),
        vessel_id: n($("productionVessel").value),
        shift_id: n($("productionShift").value),
        production_date: $("productionDate").value,
        as_per_qty: n($("productionAs").value),
        true_qty: n($("productionTrue").value),
        fuel_rate:
          $("productionRate").value === ""
            ? null
            : n($("productionRate").value),
        remarks: $("productionRemarks").value || null,
      }),
    });
    message(`Production saved; variance ${f(r.quantity_variance)}.`, "success");
    await loadProduction();
  } catch (e) {
    message(e.message, "error");
  }
}
async function loadProduction() {
  const rows = await api("/api/production");
  table(
    "productionList",
    ["ID", "Date", "Project", "Vessel", "Shift", "As-per", "True", "Fuel rate"],
    rows.map((x) => [
      x.id,
      x.production_date,
      x.project_id,
      x.vessel_id,
      x.shift_id,
      f(x.as_per_qty),
      f(x.true_qty),
      litres(x.fuel_rate),
    ]),
  );
}
async function uploadShiftAttachment(type) {
  try {
    if (!activeShift?.id) {
      throw Error("Open or load a shift first.");
    }

    const inputMap = {
      bill: "billFile",
      transfer_note: "transferNoteFile",
      sounding: "soundingFile",
    };

    const inputId = inputMap[type];

    if (!inputId) {
      throw Error("Invalid attachment type.");
    }

    const file = $(inputId)?.files?.[0];

    if (!file) {
      throw Error("Choose a file first.");
    }

    // =========================================================
    // SOUNDING
    // =========================================================
    // Soundings are real Sounding records.
    if (type === "sounding") {
      const soundingList = await api(
        `/api/soundings?shift_id=${activeShift.id}`,
      );

      if (soundingList.length >= 5) {
        throw Error(
          "This shift already has the maximum of 5 soundings.",
        );
      }

      const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp",
      ];

      if (!allowedTypes.includes(file.type)) {
        throw Error(
          "Sounding must be a JPEG, PNG, or WebP image.",
        );
      }

      const data = new FormData();
      data.append("file", file);

      const attachment = await api(
        "/api/attachments/upload",
        {
          method: "POST",
          body: data,
        },
      );

      await api(
        `/api/soundings?${params({
          shift_id: activeShift.id,
          attachment_id: attachment.id,
        })}`,
        {
          method: "POST",
        },
      );

      $(inputId).value = "";

      message(
        "Sounding uploaded and submitted.",
        "success",
      );

      await loadShiftAttachments();
      await loadShiftReport();

      return;
    }

    // =========================================================
    // BILL
    // =========================================================
    if (type === "bill") {
      const data = new FormData();
      data.append("file", file);

      const attachment = await api(
        "/api/attachments/upload",
        {
          method: "POST",
          body: data,
        },
      );

      await api(
        `/api/shifts/${activeShift.id}/attachments`,
        {
          method: "POST",
          body: JSON.stringify({
            attachment_id: attachment.id,
            attachment_type: "BILL",
          }),
        },
      );

      $(inputId).value = "";

      message("Bill uploaded.", "success");

      await loadShiftAttachments();

      return;
    }

    // =========================================================
    // TRANSFER NOTE
    // =========================================================
    if (type === "transfer_note") {
      await openTransferNotePicker(file);
      return;
    }

    throw Error("Invalid attachment type.");

  } catch (e) {
    message(e.message, "error");
  }
}

let pendingTransferNoteFile = null;
let pendingTransferNoteOptions = [];

async function openTransferNotePicker(file = $("transferNoteFile")?.files?.[0]) {
  if (!activeShift?.id) throw Error("Open or load a shift first.");
  if (!file) throw Error("Choose a transfer note file first.");

  pendingTransferNoteFile = file;
  $("transferNoteFileLabel").textContent = file.name;
  $("transferNoteChoices").innerHTML = '<div class="transfer-note-empty">Finding transfers…</div>';
  $("transferNoteUploadButton").disabled = true;
  $("transferNoteModal").classList.remove("hidden");

  try {
    const transfers = await api("/api/transfers");
    const associated = transfers.filter((transfer) =>
      transfer.status === "BALANCES_UPDATED" &&
      (Number(transfer.from_shift_id) === Number(activeShift.id) ||
        Number(transfer.to_shift_id) === Number(activeShift.id)),
    );
    const withNotes = await Promise.all(associated.map(async (transfer) => ({
      transfer,
      notes: await api(`/api/transfers/${transfer.id}/attachments`),
    })));
    pendingTransferNoteOptions = withNotes;
    renderTransferNoteChoices();
  } catch (error) {
    $("transferNoteChoices").innerHTML = `<div class="transfer-note-empty note note-err">${esc(error.message)}</div>`;
  }
}

function renderTransferNoteChoices() {
  const options = pendingTransferNoteOptions;
  const list = $("transferNoteChoices");
  const available = options.filter(({ notes }) => notes.length < 5);
  const firstAvailableId = Number(available[0]?.transfer.id);
  if (!options.length) {
    list.innerHTML = '<div class="transfer-note-empty">No completed transfers are associated with this shift.</div>';
    $("transferNoteUploadButton").disabled = true;
    return;
  }
  if (!available.length) {
    list.innerHTML = '<div class="transfer-note-empty">All associated transfers already have five notes.</div>';
    $("transferNoteUploadButton").disabled = true;
    return;
  }
  list.innerHTML = options.map(({ transfer, notes }) => {
    const disabled = notes.length >= 5;
    const from = chartVesselName(transfer.from_vessel_id);
    const to = chartVesselName(transfer.to_vessel_id);
    const date = transfer.shift_date || transfer.transfer_date;
    return `<label class="transfer-note-option ${disabled ? "is-disabled" : ""}">
      <input type="radio" name="transferNoteChoice" value="${Number(transfer.id)}" ${Number(transfer.id) === firstAvailableId ? "checked" : ""} ${disabled ? "disabled" : ""}>
      <span class="transfer-note-option-copy"><strong>Transfer #${Number(transfer.id)} · ${esc(from)} → ${esc(to)}</strong>
      <span>${date ? `Shift date ${esc(formatDateOnly(date))} · ` : ""}${litres(transfer.initiated_quantity)} L initiated${transfer.received_quantity == null ? "" : ` · ${litres(transfer.received_quantity)} L received`} · ${notes.length}/5 notes</span></span>
      ${disabled ? '<span class="muted">Full</span>' : ""}
    </label>`;
  }).join("");
  $("transferNoteUploadButton").disabled = false;
}

function closeTransferNotePicker() {
  $("transferNoteModal").classList.add("hidden");
}

async function uploadSelectedTransferNote() {
  const button = $("transferNoteUploadButton");
  const transferId = Number(document.querySelector('input[name="transferNoteChoice"]:checked')?.value);
  const selected = pendingTransferNoteOptions.find(({ transfer }) => Number(transfer.id) === transferId);
  if (!pendingTransferNoteFile || !selected || selected.notes.length >= 5) return;

  button.disabled = true;
  button.textContent = "Uploading…";
  try {
    const data = new FormData();
    data.append("file", pendingTransferNoteFile);
    const attachment = await api("/api/attachments/upload", { method: "POST", body: data });
    await api(`/api/transfers/${transferId}/attachments`, {
      method: "POST",
      body: JSON.stringify({ attachment_id: attachment.id }),
    });
    $("transferNoteFile").value = "";
    pendingTransferNoteFile = null;
    closeTransferNotePicker();
    message(`Transfer note linked to Transfer #${transferId}.`, "success");
    await loadShiftAttachments();
  } catch (error) {
    message(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Upload note";
  }
}

function chooseTransferNoteFile() {
  const input = $("transferNoteFile");
  if (input.files?.length) {
    uploadShiftAttachment("transfer_note");
    return;
  }
  input.click();
}

async function viewShiftAttachment(attachmentId) {
  try {
    const response = await fetch(
      `/api/attachments/${attachmentId}/download`,
      {
        headers: {
          Authorization: `Bearer ${token()}`,
        },
      }
    );

    if (!response.ok) {
      let detail = "Unable to open attachment.";

      try {
        const data = await response.json();
        detail = data.detail || detail;
      } catch {}

      throw new Error(detail);
    }

    const blob = await response.blob();
    const url = URL.createObjectURL(blob);

    window.open(url, "_blank");

    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    message(e.message, "error");
  }
}

async function loadShiftAttachments() {
  const list = $("attachmentList");

  if (!list) return;

  if (!activeShift) {
    list.innerHTML =
      '<div class="muted">Open a shift to view attachments.</div>';
    return;
  }

  try {
    // ---------------------------------------------------------
    // Load normal shift attachments + soundings + transfers
    // ---------------------------------------------------------
    const [attachments, soundings, transfers] = await Promise.all([
      api(`/api/shifts/${activeShift.id}/attachments`),
      api(`/api/soundings?shift_id=${activeShift.id}`),
      api("/api/transfers"),
    ]);

    const rows = [];

    // =========================================================
    // NORMAL SHIFT ATTACHMENTS
    // =========================================================
    // BILL and any legacy TRANSFER_NOTE attachments remain
    // visible here.
    for (const item of attachments) {
      // Soundings are now real Sounding records.
      if (item.attachment_type === "SOUNDING") {
        continue;
      }

      rows.push({
        type: item.attachment_type,
        filename: item.original_filename,
        attachment_id: item.attachment_id,
      });
    }

    // =========================================================
    // SHIFT SOUNDINGS
    // =========================================================
    soundings.forEach((sounding, index) => {
      rows.push({
        type: "SOUNDING",
        filename: `Sounding ${index + 1} of 5`,
        attachment_id: sounding.attachment_id,
        delete_action: canCorrectOwnEntry(sounding.submitted_by_user_id)
          ? `deleteOwnSounding(${Number(sounding.id)})`
          : null,
      });
    });

    // =========================================================
    // TRANSFER NOTES
    // =========================================================
    // Find completed transfers belonging to this shift.
    const completedTransfers = transfers.filter(
      (transfer) =>
        transfer.status === "BALANCES_UPDATED" &&
        (
          Number(transfer.from_shift_id) === Number(activeShift.id) ||
          Number(transfer.to_shift_id) === Number(activeShift.id)
        ),
    );

    // Load notes for every completed transfer belonging to this shift.
    for (const transfer of completedTransfers) {
      const transferNotes = await api(
        `/api/transfers/${transfer.id}/attachments`,
      );

      transferNotes.forEach((note, index) => {
        rows.push({
          type: "TRANSFER NOTE",
          filename:
            `Transfer #${transfer.id} — ` +
            `Note ${index + 1} of 5`,
          attachment_id: note.attachment_id,
        });
      });
    }

    // =========================================================
    // NOTHING UPLOADED
    // =========================================================
    if (!rows.length) {
      list.innerHTML =
        '<div class="muted">No attachments yet.</div>';
      return;
    }

    // =========================================================
    // DISPLAY
    // =========================================================
    list.innerHTML = rows
      .map(
        (item) => `
          <div class="attachment-item">
            <div>
              <strong>${esc(item.type)}</strong>
              <div>${esc(item.filename)}</div>
            </div>

            <div class="flex">
              <a
                href="#"
                onclick="viewShiftAttachment(${item.attachment_id}); return false;"
              >
                View
              </a>
              ${item.delete_action ? `<button class="btn btn-sm btn-danger" type="button" onclick="${item.delete_action}">Delete</button>` : ""}
            </div>
          </div>
        `,
      )
      .join("");

  } catch (e) {
    list.innerHTML =
      `<div class="error">${esc(e.message)}</div>`;
  }
}
async function loadSoundingShift() {
  try {
    const vesselId = n($("soundingVessel").value);
    const shiftDate = $("soundingDate").value;
    const shiftName = $("soundingShift").value;

    if (!vesselId) {
      throw Error("Select a vessel.");
    }

    if (!shiftDate) {
      throw Error("Select a shift date.");
    }

    if (!shiftName) {
      throw Error("Select a shift.");
    }

    // ---------------------------------------------------------
    // Find the selected shift
    // ---------------------------------------------------------

    const shift = await api(
      `/api/fuel/shift?${params({
        vessel_id: vesselId,
        shift_date: shiftDate,
        shift_name: shiftName,
      })}`,
    );

    if (!shift) {
      throw Error("Shift not found.");
    }

    // ---------------------------------------------------------
    // Load soundings belonging to this shift
    // ---------------------------------------------------------

    const [status, soundings] = await Promise.all([
      api(`/api/soundings/status?shift_id=${shift.id}`),
      api(`/api/soundings?shift_id=${shift.id}`),
    ]);

    // ---------------------------------------------------------
    // Find vessel name
    // ---------------------------------------------------------

    const vessel = vessels.find(
      (v) => Number(v.id) === Number(vesselId),
    );

    const vesselName =
      vessel?.name || `Vessel ${vesselId}`;

    // ---------------------------------------------------------
    // Status summary
    // ---------------------------------------------------------

    const count = soundings.length;

    let statusText = status.status || "UNKNOWN";

    $("soundingStatus").innerHTML = `
      <div class="note">
        <strong>${esc(vesselName)}</strong>
        · ${esc(shiftName)}
        · ${esc(shiftDate)}
        <br>
        Soundings:
        <strong>${count} / 5</strong>
        · Status:
        <strong>${esc(statusText)}</strong>
      </div>
    `;

    // ---------------------------------------------------------
    // Sounding list
    // ---------------------------------------------------------

    if (!soundings.length) {
      $("soundingList").innerHTML =
        '<div class="muted">No soundings submitted for this shift.</div>';
    } else {
      $("soundingList").innerHTML = soundings
        .map(
          (sounding, index) => `
            <div class="attachment-item">
              <div>
                <strong>Sounding ${index + 1} of 5</strong>
                <div class="muted">
                  Submitted:
                  ${esc(formatDateTime(sounding.submitted_at))}
                </div>
              </div>

              <a
                href="#"
                onclick="viewShiftAttachment(${sounding.attachment_id}); return false;"
              >
                View
              </a>
            </div>
          `,
        )
        .join("");
    }

    // ---------------------------------------------------------
    // Missing / due section
    //
    // A shift requires at least one sounding.
    // ---------------------------------------------------------

    let missingMessage = "";

    if (count === 0) {
      missingMessage = `
        <div class="note note-warn">
          <strong>Sounding required.</strong>
          This shift has no sounding yet.
        </div>
      `;
    } else if (count < 5) {
      missingMessage = `
        <div class="muted">
          ${5 - count} additional sounding(s) may still be uploaded.
          Maximum is 5 per shift.
        </div>
      `;
    } else {
      missingMessage = `
        <div class="note note-ok">
          Maximum of 5 soundings reached for this shift.
        </div>
      `;
    }

    $("missingList").innerHTML = missingMessage;

  } catch (e) {
    $("soundingStatus").innerHTML =
      `<div class="error">${esc(e.message)}</div>`;

    $("soundingList").innerHTML = "";
    $("missingList").innerHTML = "";
  }
}

function dashQuery() {
  return params({
    from_date: $("dashFrom").value,
    to_date: $("dashTo").value,
    project_id: $("dashProject").value,
    vessel_id: $("dashVessel").value,
    shift_name: $("dashShift").value,
    page_size: 30,
  });
}
let dashboardNextOffset = 30;
let dashboardCanLoadMore = false;

async function loadMoreDashboardShifts() {
  if (!dashboardCanLoadMore) return;
  try {
    const query = new URLSearchParams(dashQuery());
    query.set("page_size", "50");
    query.set("offset", String(dashboardNextOffset));
    const next = await api(`/api/dashboard/fuel?${query.toString()}`);
    appendDashboardRows(next.rows || []);
    dashboardNextOffset += (next.rows || []).length;
    dashboardCanLoadMore = dashboardNextOffset < Number(next.total_records || 0);
    renderDashboardLoadMore();
  } catch (e) {
    message(e.message, "error");
  }
}

function appendDashboardRows(rows) {
  const body = $("dashboardTable").querySelector("tbody");
  if (!body || !rows.length) return;
  const cells = rows.map((x) => [
    x.shift_date,
    esc(x.vessel_name),
    esc(x.shift_name),
    litres(x.opening_fuel),
    litres(x.received_fuel),
    litres(x.transfer_in),
    litres(x.total_engine_consumption),
    litres(x.transfer_out),
    litres(x.issue_out),
    litres(x.closing_fuel),
    x.advancement_m == null ? "—" : f(x.advancement_m),
    x.dredging_hours == null ? "—" : f(x.dredging_hours),
    esc(x.flags.join(", ")),
  ]);
  body.insertAdjacentHTML("beforeend", cells.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join(""));
}

function renderDashboardLoadMore() {
  const container = $("dashboardLoadMore");
  if (!container) return;
  container.innerHTML = dashboardCanLoadMore
    ? '<button class="btn btn-ghost" onclick="loadMoreDashboardShifts()">Load more</button>'
    : "";
}

async function loadDashboard() {
  try {
    dashboardNextOffset = 30;
    const q = dashQuery(),
      [d, b, e] = await Promise.all([
        api(`/api/dashboard/fuel?${q}&page=1`),
        api(`/api/dashboard/vessel-balances?${q}`),
        api(`/api/dashboard/efficiency?${q}`),
      ]);
    dashboardCanLoadMore = Number(d.total_pages || 0) > 1;
    $("kpis").innerHTML = [
      ["Current fuel", d.total_fuel, true],
      ["Received", d.total_received, true],
      ["Transfer in", d.total_transfer_in, true],
      ["Consumption", d.total_consumption, true],
      ["Avg. fuel consumption / day", d.average_daily_consumption, true],
      ["Transfer out", d.total_transfer_out, true],
      ["Issued to untracked vessels", d.total_issue_out, true],
      ["Advancement", d.total_advancement_m, false],
      ["Dredging hours", d.total_dredging_hours, false],
    ]
      .map(
        ([a, v, isFuel]) =>
          `<div class="kpi"><div>${a}</div><strong>${isFuel ? litres(v) : f(v)}</strong></div>`,
      )
      .join("");
    table(
      "dashboardTable",
      [
        "Date",
        "Vessel",
        "Shift",
        "Opening",
        "Received",
        "Transfer In",
        "Engine",
        "Transfer Out",
        "Fuel Issues Out",
        "Closing",
        "Advancement",
        "Dredging Hours",
        "Flags",
      ],
      d.rows.map((x) => [
        x.shift_date,
        esc(x.vessel_name),
        esc(x.shift_name),
        litres(x.opening_fuel),
        litres(x.received_fuel),
        litres(x.transfer_in),
        litres(x.total_engine_consumption),
        litres(x.transfer_out),
        litres(x.issue_out),
        litres(x.closing_fuel),
        x.advancement_m == null ? "—" : f(x.advancement_m),
        x.dredging_hours == null ? "—" : f(x.dredging_hours),
        esc(x.flags.join(", ")),
      ]),
    );
    renderDashboardLoadMore();
    table(
      "balancesTable",
      ["Vessel", "Latest opening", "Latest closing", "Threshold", "Days left", "Flags"],
      b.map((x) => [
        esc(x.vessel_name),
        litres(x.latest_opening_fuel),
        litres(x.current_fuel),
        litres(x.fuel_threshold_litres),
        f(x.estimated_days_remaining),
        esc(x.flags.join(", ")),
      ]),
    );
    const engineEfficiencyBlock = (label, rate, hours, consumption) =>
      `<div class="stat-block"><div class="stat-label">${label} · L per active hour</div><div class="stat-val">${rate == null ? "—" : `${fmt(rate)} L/hr`}</div><div class="muted">${fmt(hours)} active hr · ${fmt(consumption)} L</div></div>`;
    $("efficiencyView").innerHTML =
      `<div class="stat-row"><div class="stat-block"><div class="stat-label">Fuel consumed</div><div class="stat-val">${fmt(e.total_consumption)} L</div></div><div class="stat-block"><div class="stat-label">Production</div><div class="stat-val">${f(e.total_production)} m³</div></div><div class="stat-block"><div class="stat-label">L / m³</div><div class="stat-val">${e.consumption_per_unit == null ? "—" : fmt(e.consumption_per_unit)}</div></div>${engineEfficiencyBlock("Main Engine", e.main_engine_l_per_hour, e.main_engine_running_hours, e.main_engine_consumption)}${engineEfficiencyBlock("AUX Engine", e.aux_engine_l_per_hour, e.aux_engine_running_hours, e.aux_engine_consumption)}${engineEfficiencyBlock("DG", e.dg_l_per_hour, e.dg_running_hours, e.dg_consumption)}<div class="stat-block"><div class="stat-label">All engines · L per active hour</div><div class="stat-val">${e.total_l_per_engine_hour == null ? "—" : `${fmt(e.total_l_per_engine_hour)} L/hr`}</div><div class="muted">${fmt(e.total_engine_running_hours)} combined engine hr</div></div></div>`;
  } catch (e) {
    message(e.message, "error");
  }
}

const SHIFT_FUEL_REPORT_COLUMNS = [
  ["Vessel Name", "vessel_name", "text"],
  ["Shift Date", "shift_date", "date"],
  ["Shift Time (Morning/Evening)", "shift_name", "text"],
  ["Fuel Received Quantity (L)", "fuel_received_quantity", "number"],
  ["Fuel Received From", "fuel_received_from", "text"],
  ["Main Engine Start Time", "main_engine_start_time", "text"],
  ["Main Engine Close Time", "main_engine_close_time", "text"],
  ["Main Engine Total Running H/R", "main_engine_running_hours", "number"],
  ["Main Engine Consumption (L)", "main_engine_consumption", "number"],
  ["AUX Engine Start Time", "aux_engine_start_time", "text"],
  ["AUX Engine Close Time", "aux_engine_close_time", "text"],
  ["AUX Engine Total Running H/R", "aux_engine_running_hours", "number"],
  ["AUX Engine Consumption (L)", "aux_engine_consumption", "number"],
  ["DG Start Time", "dg_start_time", "text"],
  ["DG Close Time", "dg_close_time", "text"],
  ["DG Total Running H/R", "dg_running_hours", "number"],
  ["DG Consumption (L)", "dg_consumption", "number"],
  ["Total F.O Consumption of the Vessel (L)", "total_vessel_fo_consumption", "number"],
  ["Transfer Out (L)", "transfer_out_quantity", "number"],
  ["Transfer Out Vessel", "transfer_out_vessels", "text"],
  ["Transfer In (L)", "transfer_in_quantity", "number"],
  ["Transfer In Vessel", "transfer_in_vessels", "text"],
  ["Opening Fuel (L)", "opening_fuel", "number"],
  ["Closing Fuel (L)", "closing_fuel", "number"],
  ["Advancement (m)", "advancement_m", "number"],
  ["Dredging Hours", "dredging_hours", "number"],
  ["Sounding / Fuel Level (L)", "sounding_fuel_level_litres", "number"],
  ["Remarks", "remarks", "text"],
];

function shiftFuelReportQuery() {
  return params({
    from_date: $("shiftFuelReportFrom").value,
    to_date: $("shiftFuelReportTo").value,
    vessel_id: $("shiftFuelReportVessel").value,
  });
}

async function loadShiftFuelReport() {
  try {
    if (!['MANAGER', 'ADMIN'].includes(me?.role)) throw Error("Only managers and administrators can generate reports.");
    const rows = await api(`/api/reports/shift-fuel?${shiftFuelReportQuery()}`);
    table(
      "shiftFuelReportTable",
      SHIFT_FUEL_REPORT_COLUMNS.map(([header]) => header),
      rows.map((row) => SHIFT_FUEL_REPORT_COLUMNS.map(([_, key, type]) => {
        const value = row[key];
        if (type === "date") return esc(value ? formatDateOnly(value) : "—");
        if (type === "number") return esc(value == null ? "—" : fmt(value));
        return esc(value == null || value === "" ? "—" : value);
      })),
    );
    $("shiftFuelReportStatus").textContent = `${rows.length} shift record${rows.length === 1 ? "" : "s"} found.`;
  } catch (error) {
    $("shiftFuelReportStatus").textContent = error.message;
    message(error.message, "error");
  }
}

async function downloadShiftFuelReport(format) {
  try {
    if (!['MANAGER', 'ADMIN'].includes(me?.role)) throw Error("Only managers and administrators can export reports.");
    const response = await fetch(`/api/reports/shift-fuel.${format}?${shiftFuelReportQuery()}`, {
      headers: { Authorization: `Bearer ${token()}` },
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      throw Error(detail?.detail || "Report export failed.");
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = `shift_fuel_report.${format}`;
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (error) {
    message(error.message, "error");
  }
}

// ============================================================
// FUEL ANALYTICS / CHARTS
// ============================================================

let chartInstances = {};


// ============================================================
// VESSEL COLOURS
// ============================================================

const VESSEL_CHART_COLORS = [
  "#2563eb",
  "#059669",
  "#dc2626",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#65a30d",
  "#9333ea",
  "#0f766e",
  "#ea580c",
  "#4f46e5",
];

function vesselChartColor(vesselId, index = 0) {
  const id = Number(vesselId);

  if (Number.isFinite(id) && id > 0) {
    return VESSEL_CHART_COLORS[
      (id - 1) % VESSEL_CHART_COLORS.length
    ];
  }

  return VESSEL_CHART_COLORS[
    index % VESSEL_CHART_COLORS.length
  ];
}


// ============================================================
// DESTROY EXISTING CHARTS
// ============================================================

function destroyCharts() {
  Object.values(chartInstances).forEach((chart) => {
    try {
      chart.destroy();
    } catch (_) {}
  });

  chartInstances = {};
}


// ============================================================
// VESSEL SELECTION
// ============================================================

function renderChartVessels() {
  const container = $("chartVesselChecks");

  if (!container) {
    return;
  }

  if (!vessels || !vessels.length) {
    container.innerHTML =
      `<div class="muted">No vessels available.</div>`;
    return;
  }

  container.innerHTML = vessels
    .filter((v) => v.is_active !== false)
    .map((vessel) => {
      const id = Number(vessel.id);
      const colour = vesselChartColor(id);

      return `
        <label
          class="vessel-checkbox-item"
          style="border-left: 3px solid ${colour};"
        >
          <input
            type="checkbox"
            value="${id}"
            onchange="updateChartVesselSummary()"
          />

          <span>
            ${esc(vessel.name)}
          </span>
        </label>
      `;
    })
    .join("");

  updateChartVesselSummary();
}

function showAdminShiftSubtab(view) {
  const showArchive = view === "archive";
  $("adminShiftManageView").classList.toggle("hidden", showArchive);
  $("adminShiftArchiveView").classList.toggle("hidden", !showArchive);
  document.querySelectorAll("[data-admin-shift-subtab]").forEach((button) => {
    const active = button.dataset.adminShiftSubtab === view;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
}

function renderShiftArchiveVessels() {
  const container = $("shiftArchiveVesselChecks");
  if (!container) return;

  if (!vessels.length) {
    container.innerHTML = '<div class="muted">No vessels available.</div>';
    updateShiftArchiveVesselSummary();
    return;
  }

  container.innerHTML = vessels.map((vessel) => `
    <label class="vessel-checkbox-item">
      <input type="checkbox" value="${Number(vessel.id)}" onchange="updateShiftArchiveVesselSummary()">
      <span>${esc(vessel.name)}${vessel.is_active === false ? " (inactive)" : ""}</span>
    </label>
  `).join("");
  updateShiftArchiveVesselSummary();
}

function getSelectedShiftArchiveVessels() {
  return Array.from(
    document.querySelectorAll('#shiftArchiveVesselChecks input[type="checkbox"]:checked'),
  )
    .map((checkbox) => Number(checkbox.value))
    .filter((id) => Number.isInteger(id) && id > 0);
}

function updateShiftArchiveVesselSummary() {
  const summary = $("shiftArchiveVesselSummary");
  if (!summary) return;
  const count = getSelectedShiftArchiveVessels().length;
  summary.textContent = count
    ? `${count} vessel${count === 1 ? "" : "s"} selected.`
    : "No vessels selected.";
}

function selectAllShiftArchiveVessels() {
  document
    .querySelectorAll('#shiftArchiveVesselChecks input[type="checkbox"]')
    .forEach((checkbox) => {
      checkbox.checked = true;
    });
  updateShiftArchiveVesselSummary();
}

function clearShiftArchiveVessels() {
  document
    .querySelectorAll('#shiftArchiveVesselChecks input[type="checkbox"]')
    .forEach((checkbox) => {
      checkbox.checked = false;
    });
  updateShiftArchiveVesselSummary();
}

async function downloadShiftArchive() {
  const button = $("downloadShiftArchiveButton");
  try {
    const fromDate = $("shiftArchiveFrom").value;
    const toDate = $("shiftArchiveTo").value;
    const vesselIds = getSelectedShiftArchiveVessels();
    if (!fromDate || !toDate) throw Error("Select both a start date and an end date.");
    if (fromDate > toDate) throw Error("Start date cannot be after end date.");
    if (!vesselIds.length) throw Error("Select at least one vessel.");

    const query = new URLSearchParams({ from_date: fromDate, to_date: toDate });
    vesselIds.forEach((vesselId) => query.append("vessel_ids", String(vesselId)));
    button.disabled = true;
    const response = await fetch(`/api/admin/shift-archive.zip?${query}`, {
      headers: { Authorization: `Bearer ${token()}` },
    });
    if (!response.ok) {
      if (response.status === 401) {
        sessionStorage.removeItem("insitefuel.session");
        showLogin();
      }
      const body = await response.json().catch(() => null);
      throw Error(body?.detail || "Shift archive download failed.");
    }

    const objectUrl = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `shifts_${fromDate}_${toDate}.zip`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    message("Shift archive downloaded.", "success");
  } catch (error) {
    message(error.message, "error");
  } finally {
    button.disabled = false;
  }
}


function selectAllChartVessels() {
  document
    .querySelectorAll(
      '#chartVesselChecks input[type="checkbox"]'
    )
    .forEach((checkbox) => {
      checkbox.checked = true;
    });

  updateChartVesselSummary();
}


function clearChartVessels() {
  document
    .querySelectorAll(
      '#chartVesselChecks input[type="checkbox"]'
    )
    .forEach((checkbox) => {
      checkbox.checked = false;
    });

  updateChartVesselSummary();
}


function getSelectedChartVessels() {
  return Array.from(
    document.querySelectorAll(
      '#chartVesselChecks input[type="checkbox"]:checked'
    )
  )
    .map((checkbox) => Number(checkbox.value))
    .filter((id) => Number.isFinite(id));
}


function updateChartVesselSummary() {
  const selected = getSelectedChartVessels();
  const summary = $("chartVesselSummary");

  if (!summary) {
    return;
  }

  if (!selected.length) {
    summary.textContent = "No vessels selected.";
    return;
  }

  const names = selected.map((id) => {
    const vessel = vessels.find(
      (v) => Number(v.id) === Number(id)
    );

    return vessel?.name || `Vessel ${id}`;
  });

  summary.textContent =
    `${selected.length} vessel(s) selected: ${names.join(", ")}`;
}


function chartVesselName(id) {
  const vessel = vessels.find(
    (v) => Number(v.id) === Number(id)
  );

  return vessel?.name || `Vessel ${id}`;
}

function chartVesselCode(id){
  const vessel = vessels.find(
    (v) => Number(v.id) === Number(id)
  );

  return vessel?.code || `Vessel ${id}`;
}


// ============================================================
// DATE HELPERS
// ============================================================

function chartDateKey(value) {
  if (!value) {
    return null;
  }

  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return value;
  }

  const d = new Date(value);

  if (Number.isNaN(d.getTime())) {
    return null;
  }

  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}


function buildChartDateRange(fromDate, toDate) {
  const dates = [];

  const start = new Date(`${fromDate}T00:00:00`);
  const end = new Date(`${toDate}T00:00:00`);

  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    start > end
  ) {
    return dates;
  }

  const current = new Date(start);

  while (current <= end) {
    dates.push(
      [
        current.getFullYear(),
        String(current.getMonth() + 1).padStart(2, "0"),
        String(current.getDate()).padStart(2, "0"),
      ].join("-")
    );

    current.setDate(current.getDate() + 1);
  }

  return dates;
}


function chartDateLabel(date) {
  const d = new Date(`${date}T00:00:00`);

  if (Number.isNaN(d.getTime())) {
    return date;
  }

  return d.toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
  });
}


function chartNumber(value) {
  const valueNumber = Number(value);

  return Number.isFinite(valueNumber)
    ? valueNumber
    : 0;
}


// ============================================================
// COMMON CHART OPTIONS
// ============================================================

function lineChartOptions(yTitle) {
  return {
    responsive: true,
    maintainAspectRatio: false,

    interaction: {
      mode: "index",
      intersect: false,
    },

    plugins: {
      legend: {
        position: "top",
        labels: {
          usePointStyle: true,
          padding: 16,
        },
      },

      tooltip: {
        callbacks: {
          label: (context) => {
            if (context.raw === null) {
              return `${context.dataset.label}: No data`;
            }

            return `${context.dataset.label}: ${chartNumber(
              context.raw
            ).toLocaleString(undefined, {
              maximumFractionDigits: 0,
            })} ${yTitle}`;
          },
        },
      },
    },

    scales: {
      x: {
        grid: {
          display: false,
        },

        ticks: {
          autoSkip: true,
          maxRotation: 0,
        },
      },

      y: {
        beginAtZero: true,

        title: {
          display: true,
          text: yTitle,
        },
        ticks: {
          callback: (value) => Math.round(Number(value)).toLocaleString(),
        },
      },
    },
  };
}


// ============================================================
// MAIN CHART LOADER
// ============================================================

async function loadCharts() {
  try {
    const fromDate = $("chartFrom").value;
    const toDate = $("chartTo").value;
    const shift = $("chartShift").value;

    if (!fromDate || !toDate) {
      throw Error(
        "Select both From Date and To Date."
      );
    }

    if (fromDate > toDate) {
      throw Error(
        "From Date cannot be after To Date."
      );
    }

    const selectedVessels =
      getSelectedChartVessels();

    if (!selectedVessels.length) {
      destroyCharts();

      $("chartArea").innerHTML = `
        <div class="card chart-empty">
          <h3>Select at least one vessel</h3>
          <p>
            Choose one or more vessels above
            and click Update Charts.
          </p>
        </div>
      `;

      return;
    }

    destroyCharts();

    $("chartArea").innerHTML = `
      <div class="card chart-loading">
        <strong>Loading fuel analytics...</strong>
      </div>
    `;


    // ==========================================================
    // FETCH FUEL DASHBOARD DATA
    // ==========================================================

    const query = new URLSearchParams();

    query.set("from_date", fromDate);
    query.set("to_date", toDate);
    query.set("page_size", "200");

    if (shift) {
      query.set("shift_name", shift);
    }

    const dashboard =
      await api(
        `/api/dashboard/fuel?${query.toString()}`
      );

    const allRows = Array.isArray(dashboard?.rows)
      ? dashboard.rows
      : [];
    for (let page = 2; page <= Number(dashboard?.total_pages || 0); page += 1) {
      query.set("page", String(page));
      const nextPage = await api(`/api/dashboard/fuel?${query.toString()}`);
      if (Array.isArray(nextPage?.rows)) allRows.push(...nextPage.rows);
    }


    // Only selected vessels.
    const selectedSet =
      new Set(selectedVessels.map(Number));

    const rows = allRows.filter(
      (row) =>
        selectedSet.has(
          Number(row.vessel_id)
        )
    );


    const dates =
      buildChartDateRange(
        fromDate,
        toDate
      );


    // ==========================================================
    // NO DATA
    // ==========================================================

    if (!rows.length) {
      $("chartArea").innerHTML = `
        <div class="card chart-empty">
          <h3>No data available</h3>
          <p>
            No fuel records were found for
            the selected vessels and date range.
          </p>
        </div>
      `;

      return;
    }


    // ==========================================================
    // PREPARE DAILY DATA
    // ==========================================================

    const daily = {};

    selectedVessels.forEach((vesselId) => {
      daily[vesselId] = {};

      dates.forEach((date) => {
        daily[vesselId][date] = {
          consumption: null,

          closing: null,

          me: 0,
          meHours: 0,

          aux: 0,
          auxHours: 0,

          dg: 0,
          dgHours: 0,

          hasData: false,
        };
      });
    });


    rows.forEach((row) => {
      const vesselId =
        Number(row.vessel_id);

      const date =
        chartDateKey(row.shift_date);

      if (
        !daily[vesselId] ||
        !date
      ) {
        return;
      }

      if (!daily[vesselId][date]) {
        daily[vesselId][date] = {
          consumption: null,
          closing: null,
          me: 0,
          meHours: 0,
          aux: 0,
          auxHours: 0,
          dg: 0,
          dgHours: 0,
          hasData: false,
        };
      }

      const item =
        daily[vesselId][date];

      item.hasData = true;


      // --------------------------------------------------------
      // Consumption
      // --------------------------------------------------------

      item.consumption =
        (item.consumption ?? 0) +
        chartNumber(
          row.total_engine_consumption
        );


      // --------------------------------------------------------
      // Closing balance
      //
      // If both Morning and Evening exist,
      // the later Evening row becomes the
      // end-of-day closing.
      // --------------------------------------------------------

      const closing =
        row.closing_fuel;

      if (
        closing !== null &&
        closing !== undefined
      ) {
        item.closing =
          chartNumber(closing);
      }


      // --------------------------------------------------------
      // ME
      // --------------------------------------------------------

      item.me +=
        chartNumber(
          row.me_consumption
        );

      item.meHours +=
        chartNumber(
          row.me_hours
        );


      // --------------------------------------------------------
      // AUX
      // --------------------------------------------------------

      item.aux +=
        chartNumber(
          row.aux_consumption
        );

      item.auxHours +=
        chartNumber(
          row.aux_hours
        );


      // --------------------------------------------------------
      // DG
      // --------------------------------------------------------

      item.dg +=
        chartNumber(
          row.dg_consumption
        );

      item.dgHours +=
        chartNumber(
          row.dg_hours
        );
    });


    // ==========================================================
    // CHART AREA
    // ==========================================================

    $("chartArea").innerHTML = `
      <div class="chart-grid">

        <!-- DAILY FUEL CONSUMPTION -->

        <div class="card chart-card chart-card-wide">
          <div class="chart-card-title">
            Daily Fuel Consumption
          </div>

          <div class="chart-card-subtitle">
            Daily engine fuel consumption by vessel
          </div>

          <div class="chart-container">
            <canvas id="dailyFuelChart"></canvas>
          </div>
        </div>


        <!-- L/HR -->

        <div class="card chart-card">
          <div class="chart-card-title">
            L/hr Efficiency
          </div>

          <div class="chart-card-subtitle">
            Calculated engine fuel rate by vessel
          </div>

          <div class="chart-container">
            <canvas id="efficiencyChart"></canvas>
          </div>
        </div>


        <!-- CLOSING -->

        <div class="card chart-card">
          <div class="chart-card-title">
            Closing Fuel Balance
          </div>

          <div class="chart-card-subtitle">
            End-of-day closing fuel by vessel
          </div>

          <div class="chart-container">
            <canvas id="closingBalanceChart"></canvas>
          </div>
        </div>


        <!-- VESSEL COMPARISON -->

        <div class="card chart-card">
          <div class="chart-card-title">
            Vessel Consumption Comparison
          </div>

          <div class="chart-card-subtitle">
            Total engine fuel consumed in selected period
          </div>

          <div class="chart-container">
            <canvas id="vesselConsumptionChart"></canvas>
          </div>
        </div>


        <!-- ENGINE MIX -->

        <div class="card chart-card">
          <div class="chart-card-title">
            Engine Fuel Mix
          </div>

          <div class="chart-card-subtitle">
            ME vs AUX vs DG
          </div>

          <div class="chart-container">
            <canvas id="engineMixChart"></canvas>
          </div>
        </div>

      </div>
    `;


    // ==========================================================
    // 1. DAILY FUEL CONSUMPTION
    // ==========================================================

    const dailyDatasets =
      selectedVessels.map(
        (vesselId, index) => {

          const colour =
            vesselChartColor(
              vesselId,
              index
            );

          return {
            label:
              chartVesselName(
                vesselId
              ),

            data: dates.map((date) => {
              const item =
                daily[vesselId]?.[date];

              if (!item?.hasData) {
                return null;
              }

              return item.consumption;
            }),

            borderColor: colour,
            backgroundColor: colour,

            borderWidth: 2,

            pointRadius: 3,
            pointHoverRadius: 5,

            tension: 0.25,

            fill: false,

            spanGaps: false,
          };
        }
      );


    chartInstances.daily =
      new Chart(
        $("dailyFuelChart"),
        {
          type: "line",

          data: {
            labels:
              dates.map(chartDateLabel),

            datasets:
              dailyDatasets,
          },

          options:
            lineChartOptions("L"),
        }
      );


    // ==========================================================
    // 2. L/HR EFFICIENCY
    // ==========================================================

    const efficiencyValues =
      selectedVessels.map(
        (vesselId) => {

          let litres = 0;
          let hours = 0;

          dates.forEach((date) => {
            const item =
              daily[vesselId]?.[date];

            if (!item?.hasData) {
              return;
            }

            litres +=
              item.me +
              item.aux +
              item.dg;

            hours +=
              item.meHours +
              item.auxHours +
              item.dgHours;
          });

          return hours > 0
            ? litres / hours
            : null;
        }
      );


    chartInstances.efficiency =
      new Chart(
        $("efficiencyChart"),
        {
          type: "bar",

          data: {
            labels:
              selectedVessels.map(
                chartVesselName
              ),

            datasets: [
              {
                label: "Average L/hr",

                data:
                  efficiencyValues,

                backgroundColor:
                  selectedVessels.map(
                    (id) =>
                      vesselChartColor(id)
                  ),

                borderWidth: 0,

                borderRadius: 5,
              },
            ],
          },

          options: {
            responsive: true,
            maintainAspectRatio: false,

            plugins: {
              legend: {
                display: false,
              },

              tooltip: {
                callbacks: {
                  label: (context) => {
                    if (
                      context.raw === null
                    ) {
                      return "No engine data";
                    }

                    return `${
                      Math.round(Number(context.raw)).toLocaleString()
                    } L/hr`;
                  },
                },
              },
            },

            scales: {
              x: {
                grid: {
                  display: false,
                },
              },

              y: {
                beginAtZero: true,

                title: {
                  display: true,
                  text: "L/hr",
                },
                ticks: {
                  callback: (value) => Math.round(Number(value)).toLocaleString(),
                },
              },
            },
          },
        }
      );


    // ==========================================================
    // 3. CLOSING BALANCE
    // ==========================================================

    const closingDatasets =
      selectedVessels.map(
        (vesselId, index) => {

          const colour =
            vesselChartColor(
              vesselId,
              index
            );

          return {
            label:
              chartVesselName(
                vesselId
              ),

            data: dates.map((date) => {
              const item =
                daily[vesselId]?.[date];

              if (
                !item?.hasData ||
                item.closing === null
              ) {
                return null;
              }

              return item.closing;
            }),

            borderColor: colour,
            backgroundColor: colour,

            borderWidth: 2,

            pointRadius: 3,
            pointHoverRadius: 5,

            tension: 0.25,

            fill: false,

            spanGaps: false,
          };
        }
      );


    chartInstances.closing =
      new Chart(
        $("closingBalanceChart"),
        {
          type: "line",

          data: {
            labels:
              dates.map(chartDateLabel),

            datasets:
              closingDatasets,
          },

          options:
            lineChartOptions("L"),
        }
      );


    // ==========================================================
    // 4. VESSEL COMPARISON
    // ==========================================================

    const vesselTotals =
      selectedVessels.map(
        (vesselId) => {

          let total = 0;

          dates.forEach((date) => {
            const item =
              daily[vesselId]?.[date];

            if (!item?.hasData) {
              return;
            }

            total +=
              chartNumber(
                item.consumption
              );
          });

          return {
            id: vesselId,

            name:
              chartVesselName(
                vesselId
              ),

            total,
          };
        }
      );


    chartInstances.comparison =
      new Chart(
        $("vesselConsumptionChart"),
        {
          type: "bar",

          data: {
            labels:
              vesselTotals.map(
                (x) => x.name
              ),

            datasets: [
              {
                label:
                  "Fuel consumption",

                data:
                  vesselTotals.map(
                    (x) => x.total
                  ),

                backgroundColor:
                  vesselTotals.map(
                    (x) =>
                      vesselChartColor(
                        x.id
                      )
                  ),

                borderWidth: 0,

                borderRadius: 5,
              },
            ],
          },

          options: {
            responsive: true,
            maintainAspectRatio: false,

            plugins: {
              legend: {
                display: false,
              },

              tooltip: {
                callbacks: {
                  label: (context) =>
                    `${chartNumber(
                      context.raw
                    ).toLocaleString(undefined, { maximumFractionDigits: 0 })} L`,
                },
              },
            },

            scales: {
              x: {
                grid: {
                  display: false,
                },
              },

              y: {
                beginAtZero: true,

                title: {
                  display: true,
                  text: "Litres",
                },
                ticks: {
                  callback: (value) => Math.round(Number(value)).toLocaleString(),
                },
              },
            },
          },
        }
      );


    // ==========================================================
    // 5. ENGINE MIX
    // ==========================================================

    let meTotal = 0;
    let auxTotal = 0;
    let dgTotal = 0;

    selectedVessels.forEach(
      (vesselId) => {

        dates.forEach((date) => {
          const item =
            daily[vesselId]?.[date];

          if (!item?.hasData) {
            return;
          }

          meTotal += item.me;
          auxTotal += item.aux;
          dgTotal += item.dg;
        });
      }
    );


    const engineTotal =
      meTotal +
      auxTotal +
      dgTotal;


    chartInstances.engineMix =
      new Chart(
        $("engineMixChart"),
        {
          type: "doughnut",

          data: {
            labels: [
              "ME",
              "AUX",
              "DG",
            ],

            datasets: [
              {
                data: [
                  meTotal,
                  auxTotal,
                  dgTotal,
                ],

                backgroundColor: [
                  "#2563eb",
                  "#059669",
                  "#d97706",
                ],

                borderWidth: 2,
              },
            ],
          },

          options: {
            responsive: true,
            maintainAspectRatio: false,

            cutout: "62%",

            plugins: {
              legend: {
                position: "bottom",

                labels: {
                  usePointStyle: true,
                  padding: 18,
                },
              },

              tooltip: {
                callbacks: {
                  label: (context) => {
                    const value =
                      chartNumber(
                        context.raw
                      );

                    const percentage =
                      engineTotal > 0
                        ? (
                            value /
                            engineTotal *
                            100
                          ).toFixed(1)
                        : "0.0";

                    return `${
                      context.label
                    }: ${
                      value.toLocaleString(undefined, { maximumFractionDigits: 0 })
                    } L (${
                      percentage
                    }%)`;
                  },
                },
              },
            },
          },
        }
      );


  } catch (e) {

    destroyCharts();

    const area =
      $("chartArea");

    if (area) {
      area.innerHTML = `
        <div class="card chart-error">
          <div class="note note-err">
            ${esc(e.message)}
          </div>
        </div>
      `;
    }
  }
}
async function downloadBackup(filename) {
  try {
    const r = await fetch(`/api/backup/${encodeURIComponent(filename)}/download`, {
      headers: { Authorization: `Bearer ${token()}` },
    });
    if (!r.ok) throw Error("Download failed. Refresh the list and try again.");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await r.blob());
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    message(e.message, "error");
  }
}

async function downloadExport(type) {
  try {
    const r = await fetch(`/api/export/${type}?${dashQuery()}`, {
      headers: { Authorization: `Bearer ${token()}` },
    });
    if (!r.ok) throw Error("Export failed.");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await r.blob());
    a.download = `insitefuel.${type === "excel" ? "xlsx" : type}`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    message(e.message, "error");
  }
}


function renderMasters() {
  // -----------------------------
  // VESSEL TYPES (admin only)
  // -----------------------------
  table(
    "vesselTypesList",
    ["Type", "Vessels using it", "Advancement & dredging hours at close", "Status"],
    vesselTypes.map((x) => [
      esc(x.name),
      x.vessel_count,
      `<button class="btn btn-sm" type="button"
        onclick="toggleVesselTypeDredgingData(${x.id}, ${Boolean(x.requires_dredging_data)})">
        ${x.requires_dredging_data ? "Required" : "Not required"}
      </button>`,
      `<button
        class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
        onclick="toggleVesselTypeActive(${x.id}, ${x.is_active})">
        ${x.is_active ? "Active" : "Inactive"}
      </button>`,
    ]),
  );

  // -----------------------------
  // PROJECTS
  // -----------------------------
  table(
    "projectsList",
    ["ID", "Name", "Code", "Description", "Status", "Actions"],
    projects.map((x) => [
      x.id,
      esc(x.name),
      esc(x.code),
      esc(x.description || ""),
      `<button
        class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
        onclick="toggleProjectActive(${x.id}, ${x.is_active})">
        ${x.is_active ? "Active" : "Inactive"}
      </button>`,
      `<button
        class="btn btn-sm btn-warn"
        onclick="editProject(${x.id})">
        Edit
      </button>`,
    ]),
  );


    // -----------------------------
  // SITES
  // -----------------------------
  table(
    "sitesList",
    ["Project", "Site", "Code", "Status", "Actions"],
    sites.map((x) => {
      const project = projects.find(
        (p) => Number(p.id) === Number(x.project_id),
      );

      return [
        project
          ? `${esc(project.name)} (${esc(project.code)})`
          : `Project ${x.project_id}`,
        esc(x.name),
        esc(x.site_code),
        `<button
          class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
          onclick="toggleSiteActive(${x.id}, ${x.is_active})">
          ${x.is_active ? "Active" : "Inactive"}
        </button>`,
        `<button
          class="btn btn-sm btn-warn"
          onclick="editSite(${x.id})">
          Edit
        </button>`,
      ];
    }),
  );


  // -----------------------------
  // VESSELS
  // -----------------------------
  table(
    "vesselsList",
    ["ID", "Project", "Site", "Vessel", "Code", "Type", "Manual min. (L)", "Status", "Actions"],
    vessels.map((x) => {
      const project = projects.find(
        (p) => Number(p.id) === Number(x.project_id),
      );

      const site = sites.find(
        (s) => Number(s.id) === Number(x.site_id),
      );

      return [
        x.id,
        project
          ? `${esc(project.name)} (${esc(project.code)})`
          : `Project ${x.project_id}`,
        site
          ? `${esc(site.name)} (${esc(site.site_code)})`
          : "No site assigned",
        esc(x.name),
        esc(x.code),
        esc(x.vessel_type),
        litres(x.fuel_threshold_litres),
        `<button
          class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
          onclick="toggleVesselActive(${x.id}, ${x.is_active})">
          ${x.is_active ? "Active" : "Inactive"}
        </button>`,
        `<button
          class="btn btn-sm btn-warn"
          onclick="editVessel(${x.id})">
          Edit
        </button>`,
      ];
    }),
  );

  // -----------------------------
  // EQUIPMENT
  // -----------------------------
  table(
    "equipmentList",
    ["ID", "Vessel", "Equipment", "Type", "Code", "Status", "Actions"],
    equipment.map((x) => [
      x.id,
      chartVesselCode(x.vessel_id),
      esc(x.name),
      esc(x.equipment_type),
      esc(x.code),
      `<button
        class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
        onclick="toggleEquipmentActive(${x.id}, ${x.is_active})">
        ${x.is_active ? "Active" : "Inactive"}
      </button>`,
      `<button
        class="btn btn-sm btn-warn"
        onclick="editEquipment(${x.id})">
        Edit
      </button>`,
    ]),
  );
}


// ============================================================
// PROJECTS
// ============================================================

function addProject() {
  const tableEl = document.querySelector("#projectsList table");
  if (!tableEl) return;

  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  // Prevent multiple add rows
  if (tbody.querySelector(".new-project-row")) return;

  const row = document.createElement("tr");
  row.className = "new-project-row";

  row.innerHTML = `
    <td>New</td>
    <td>
      <input
        type="text"
        id="newProjectName"
        placeholder="Project name"
      />
    </td>
    <td>
      <input
        type="text"
        id="newProjectCode"
        placeholder="Code"
      />
    </td>
    <td>
      <input
        type="text"
        id="newProjectDescription"
        placeholder="Description"
      />
    </td>
    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveNewProject()">
        Save
      </button>
    </td>
    <td>
      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  tbody.prepend(row);

  document.querySelector("#newProjectName")?.focus();
}


async function saveNewProject() {
  try {
    const name = document.querySelector("#newProjectName")?.value.trim();
    const code = document.querySelector("#newProjectCode")?.value.trim();
    const description =
      document.querySelector("#newProjectDescription")?.value.trim();

    if (!name) {
      throw Error("Project name is required.");
    }

    if (!code) {
      throw Error("Project code is required.");
    }

    await api("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name,
        code,
        description: description || null,
      }),
    });

    message("Project created successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function editProject(id) {
  const project = projects.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!project) {
    message("Project not found.", "error");
    return;
  }

  const tableEl = document.querySelector("#projectsList table");
  if (!tableEl) return;

  const rows = Array.from(
    tableEl.querySelectorAll("tbody tr"),
  );

  const row = rows.find(
    (r) => r.children[0]?.textContent.trim() === String(id),
  );

  if (!row) return;

  row.innerHTML = `
    <td>${project.id}</td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editProjectName_${id}"
        value="${esc(project.name || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editProjectCode_${id}"
        value="${esc(project.code || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editProjectDescription_${id}"
        value="${esc(project.description || "")}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editProjectStatus_${id}">
        <option value="true" ${project.is_active ? "selected" : ""}>
          Active
        </option>
        <option value="false" ${!project.is_active ? "selected" : ""}>
          Inactive
        </option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveProject(${id})">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  document
    .querySelector(`#editProjectName_${id}`)
    ?.focus();
}


async function saveProject(id) {
  try {
    const name = document
      .querySelector(`#editProjectName_${id}`)
      ?.value.trim();

    const code = document
      .querySelector(`#editProjectCode_${id}`)
      ?.value.trim();

    const description = document
      .querySelector(`#editProjectDescription_${id}`)
      ?.value.trim();

    const isActive =
      document
        .querySelector(`#editProjectStatus_${id}`)
        ?.value === "true";

    if (!name) {
      throw Error("Project name is required.");
    }

    if (!code) {
      throw Error("Project code is required.");
    }

    const confirmed = await uiConfirm(
      `Save changes to project "${name}"?`,
    );

    if (!confirmed) return;

    await api(`/api/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        name,
        code,
        description: description || null,
        is_active: isActive,
      }),
    });

    message("Project updated successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function createVesselType() {
  try {
    const name = $("masterVesselTypeName").value.trim();
    if (!name) throw Error("Enter a vessel type name.");
    await api("/api/vessel-types", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    $("masterVesselTypeName").value = "";
    message(`Vessel type "${name}" added.`, "success");
    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}

async function toggleVesselTypeActive(id, currentlyActive) {
  const type = vesselTypes.find((x) => Number(x.id) === Number(id));
  if (!type) return;
  const action = currentlyActive ? "Deactivate" : "Activate";
  const note = currentlyActive
    ? "\n\nIt will no longer be offered for new vessels. Vessels already using it keep it."
    : "";
  if (!await uiConfirm(`${action} vessel type "${type.name}"?${note}`)) return;
  try {
    await api(`/api/vessel-types/${id}`, {
      method: "PUT",
      body: JSON.stringify({ is_active: !currentlyActive }),
    });
    message(`Vessel type "${type.name}" is now ${currentlyActive ? "inactive" : "active"}.`, "success");
    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}

async function toggleVesselTypeDredgingData(id, currentlyRequired) {
  const type = vesselTypes.find((x) => Number(x.id) === Number(id));
  if (!type) return;
  const question = currentlyRequired
    ? `Stop requiring advancement and dredging hours when closing shifts of "${type.name}" vessels?`
    : `Require advancement and dredging hours before closing shifts of "${type.name}" vessels?`;
  if (!await uiConfirm(`${question}\n\nThis applies to shifts closed from now on; closed shifts are not changed.`)) return;
  try {
    await api(`/api/vessel-types/${id}`, {
      method: "PUT",
      body: JSON.stringify({ requires_dredging_data: !currentlyRequired }),
    });
    message(`"${type.name}": advancement and dredging hours are now ${currentlyRequired ? "optional" : "required"} at shift close.`, "success");
    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}

async function toggleProjectActive(id, currentlyActive) {
  const project = projects.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!project) {
    message("Project not found.", "error");
    return;
  }

  const newStatus = !currentlyActive;

  const confirmed = await uiConfirm(
    `${newStatus ? "Activate" : "Deactivate"} project "${project.name}"?`,
  );

  if (!confirmed) return;

  try {
    await api(`/api/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: project.name,
        code: project.code,
        description: project.description || null,
        is_active: newStatus,
      }),
    });

    message(
      `Project "${project.name}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success",
    );

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}



// ============================================================
// SITES
// ============================================================

function addSite() {
  const tableEl = document.querySelector("#sitesList table");
  if (!tableEl) return;

  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  // Prevent multiple add rows
  if (tbody.querySelector(".new-site-row")) return;

  const projectOptions = projects
    .filter((p) => p.is_active !== false)
    .map(
      (p) => `
        <option value="${p.id}">
          ${esc(p.name)} (${esc(p.code)})
        </option>
      `,
    )
    .join("");

  const row = document.createElement("tr");
  row.className = "new-site-row";

  row.innerHTML = `
    <td>
      <select
        class="master-inline-input"
        id="newSiteProject">
        <option value="">Select Project</option>
        ${projectOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="newSiteName"
        placeholder="Site name"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="newSiteCode"
        placeholder="Site code"
      />
    </td>

    <td>
      <span class="muted">Active</span>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveNewSite()">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  tbody.prepend(row);

  document.querySelector("#newSiteProject")?.focus();
}


async function saveNewSite() {
  try {
    const projectId = Number(
      document.querySelector("#newSiteProject")?.value,
    );

    const name =
      document.querySelector("#newSiteName")?.value.trim();

    const siteCode =
      document.querySelector("#newSiteCode")?.value.trim();

    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw Error("Please select a project.");
    }

    if (!name) {
      throw Error("Site name is required.");
    }

    if (!siteCode) {
      throw Error("Site code is required.");
    }

    await api("/api/sites", {
      method: "POST",
      body: JSON.stringify({
        project_id: projectId,
        name,
        site_code: siteCode,
        is_active: true,
      }),
    });

    message("Site created successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function editSite(id) {
  const site = sites.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!site) {
    message("Site not found.", "error");
    return;
  }

  const tableEl = document.querySelector("#sitesList table");
  if (!tableEl) return;

  const rows = Array.from(
    tableEl.querySelectorAll("tbody tr"),
  );

  const row = rows.find((r) => {
    const editButton = r.querySelector(
      `button[onclick="editSite(${id})"]`,
    );

    return !!editButton;
  });

  if (!row) return;

  const projectOptions = projects
    .filter((p) => p.is_active !== false || Number(p.id) === Number(site.project_id))
    .map(
      (p) => `
        <option
          value="${p.id}"
          ${Number(p.id) === Number(site.project_id) ? "selected" : ""}>
          ${esc(p.name)} (${esc(p.code)})
        </option>
      `,
    )
    .join("");

  row.innerHTML = `
    <td>
      <select
        class="master-inline-input"
        id="editSiteProject_${id}">
        ${projectOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editSiteName_${id}"
        value="${esc(site.name || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editSiteCode_${id}"
        value="${esc(site.site_code || "")}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editSiteStatus_${id}">
        <option
          value="true"
          ${site.is_active ? "selected" : ""}>
          Active
        </option>

        <option
          value="false"
          ${!site.is_active ? "selected" : ""}>
          Inactive
        </option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveSite(${id})">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  document
    .querySelector(`#editSiteName_${id}`)
    ?.focus();
}


async function saveSite(id) {
  try {
    const projectId = Number(
      document.querySelector(`#editSiteProject_${id}`)?.value,
    );

    const name = document
      .querySelector(`#editSiteName_${id}`)
      ?.value.trim();

    const siteCode = document
      .querySelector(`#editSiteCode_${id}`)
      ?.value.trim();

    const isActive =
      document.querySelector(`#editSiteStatus_${id}`)?.value ===
      "true";

    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw Error("Please select a project.");
    }

    if (!name) {
      throw Error("Site name is required.");
    }

    if (!siteCode) {
      throw Error("Site code is required.");
    }

    const confirmed = await uiConfirm(
      `Save changes to site "${name}"?`,
    );

    if (!confirmed) return;

    await api(`/api/sites/${id}`, {
      method: "PUT",
      body: JSON.stringify({
        project_id: projectId,
        name,
        site_code: siteCode,
        is_active: isActive,
      }),
    });

    message("Site updated successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function toggleSiteActive(id, currentlyActive) {
  const site = sites.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!site) {
    message("Site not found.", "error");
    return;
  }

  const newStatus = !currentlyActive;

  const confirmed = await uiConfirm(
    `${newStatus ? "Activate" : "Deactivate"} site "${site.name}"?`,
  );

  if (!confirmed) return;

  try {
    await api(`/api/sites/${id}`, {
      method: "PUT",
      body: JSON.stringify({
        project_id: site.project_id,
        name: site.name,
        site_code: site.site_code,
        is_active: newStatus,
      }),
    });

    message(
      `Site "${site.name}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success",
    );

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// VESSELS
// ============================================================
// Active vessel types from the admin-managed master list. `current` keeps a
// vessel's existing type selectable even after that type is deactivated.
function vesselTypeNames(current = "") {
  const names = vesselTypes.filter((t) => t.is_active).map((t) => t.name);
  if (current && !names.includes(current)) names.push(current);
  return names;
}


function addVessel() {
  const tableEl = document.querySelector("#vesselsList table");
  if (!tableEl) return;

  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  if (tbody.querySelector(".new-vessel-row")) return;

  const projectOptions = projects
    .filter((p) => p.is_active !== false)
    .map(
      (p) =>
        `<option value="${p.id}">
          ${esc(p.name)} (${esc(p.code)})
        </option>`,
    )
    .join("");

  const typeOptions = vesselTypeNames()
    .map(
      (type) =>
        `<option value="${esc(type)}">${esc(type)}</option>`,
    )
    .join("");

  const row = document.createElement("tr");
  row.className = "new-vessel-row";

  row.innerHTML = `
    <td>New</td>

    <td>
      <select
        id="newVesselProject"
        onchange="populateNewVesselSites()">
        <option value="">Select Project</option>
        ${projectOptions}
      </select>
    </td>

    <td>
      <select id="newVesselSite">
        <option value="">Select Project First</option>
      </select>
    </td>

    <td>
      <input
        type="text"
        id="newVesselName"
        placeholder="Vessel name"
      />
    </td>

    <td>
      <input
        type="text"
        id="newVesselCode"
        placeholder="Required code"
      />
    </td>

    <td>
      <select id="newVesselType">
        <option value="">Select Type</option>
        ${typeOptions}
      </select>
    </td>

    <td>
      <input
        type="number"
        id="newVesselThreshold"
        min="0"
        step="0.001"
        value="0"
      />
    </td>

    <td>
      <select id="newVesselStatus">
        <option value="true">Active</option>
        <option value="false">Inactive</option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveNewVessel()">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  tbody.prepend(row);

  document.querySelector("#newVesselName")?.focus();
}

function populateNewVesselSites() {
  const projectId = Number(
    document.querySelector("#newVesselProject")?.value,
  );

  const siteSelect = document.querySelector("#newVesselSite");

  if (!siteSelect) return;

  if (!projectId) {
    siteSelect.innerHTML =
      `<option value="">Select Project First</option>`;
    return;
  }

  const projectSites = sites
    .filter(
      (s) =>
        Number(s.project_id) === projectId &&
        s.is_active !== false,
    )
    .sort((a, b) =>
      String(a.name).localeCompare(String(b.name)),
    );

  siteSelect.innerHTML =
    `<option value="">Select Site</option>` +
    projectSites
      .map(
        (s) =>
          `<option value="${s.id}">
            ${esc(s.name)} (${esc(s.site_code)})
          </option>`,
      )
      .join("");
}

async function saveNewVessel() {
  try {
    const projectId = Number(
      document.querySelector("#newVesselProject")?.value,
    );

    const siteId = Number(
      document.querySelector("#newVesselSite")?.value,
    );

    const name = document
      .querySelector("#newVesselName")
      ?.value.trim();

    const code = document
      .querySelector("#newVesselCode")
      ?.value.trim();

    const vesselType = document
      .querySelector("#newVesselType")
      ?.value;

    const threshold = Number(
      document.querySelector("#newVesselThreshold")?.value,
    );

    const isActive =
      document.querySelector("#newVesselStatus")?.value === "true";

    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw Error("Please select a project.");
    }

    if (!Number.isInteger(siteId) || siteId <= 0) {
      throw Error("Please select a site.");
    }

    if (!name) {
      throw Error("Vessel name is required.");
    }

    if (!code) {
      throw Error("Vessel code is required.");
    }

    if (!vesselType) {
      throw Error("Please select a vessel type.");
    }

    if (!Number.isFinite(threshold) || threshold < 0) {
      throw Error("Invalid fuel threshold.");
    }

    await api("/api/vessels", {
      method: "POST",
      body: JSON.stringify({
        project_id: projectId,
        site_id: siteId,
        name,
        code,
        vessel_type: vesselType,
        is_active: isActive,
        fuel_threshold_litres: threshold,
      }),
    });

    message("Vessel created successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function editVessel(id) {
  const vessel = vessels.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!vessel) {
    message("Vessel not found.", "error");
    return;
  }

  const tableEl = document.querySelector("#vesselsList table");
  if (!tableEl) return;

  const rows = Array.from(
    tableEl.querySelectorAll("tbody tr"),
  );

  const row = rows.find(
    (r) => r.children[0]?.textContent.trim() === String(id),
  );

  if (!row) return;

  const projectOptions = projects
    .map(
      (p) =>
        `<option
          value="${p.id}"
          ${Number(p.id) === Number(vessel.project_id) ? "selected" : ""}>
          ${esc(p.name)} (${esc(p.code)})
        </option>`,
    )
    .join("");

  const siteOptions = sites
    .filter(
      (s) =>
        Number(s.project_id) === Number(vessel.project_id) &&
        s.is_active !== false,
    )
    .map(
      (s) =>
        `<option
          value="${s.id}"
          ${Number(s.id) === Number(vessel.site_id) ? "selected" : ""}>
          ${esc(s.name)} (${esc(s.site_code)})
        </option>`,
    )
    .join("");

  const typeOptions = vesselTypeNames(vessel.vessel_type)
    .map(
      (type) =>
        `<option
          value="${esc(type)}"
          ${type === vessel.vessel_type ? "selected" : ""}>
          ${esc(type)}
        </option>`,
    )
    .join("");

  row.innerHTML = `
    <td>${vessel.id}</td>

    <td>
      <select
        class="master-inline-input"
        id="editVesselProject_${id}"
        onchange="populateEditVesselSites(${id})">
        ${projectOptions}
      </select>
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editVesselSite_${id}">
        <option value="">Select Site</option>
        ${siteOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editVesselName_${id}"
        value="${esc(vessel.name || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editVesselCode_${id}"
        value="${esc(vessel.code || "")}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editVesselType_${id}">
        <option value="">Select Type</option>
        ${typeOptions}
      </select>
    </td>

    <td>
      <input
        type="number"
        class="master-inline-input"
        id="editVesselThreshold_${id}"
        min="0"
        step="0.001"
        value="${vessel.fuel_threshold_litres ?? 0}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editVesselStatus_${id}">
        <option value="true" ${vessel.is_active ? "selected" : ""}>
          Active
        </option>
        <option value="false" ${!vessel.is_active ? "selected" : ""}>
          Inactive
        </option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveVessel(${id})">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  document
    .querySelector(`#editVesselName_${id}`)
    ?.focus();
}
function populateEditVesselSites(id) {
  const projectId = Number(
    document.querySelector(`#editVesselProject_${id}`)?.value,
  );

  const siteSelect = document.querySelector(
    `#editVesselSite_${id}`,
  );

  if (!siteSelect) return;

  if (!projectId) {
    siteSelect.innerHTML =
      `<option value="">Select Site</option>`;
    return;
  }

  const projectSites = sites
    .filter(
      (s) =>
        Number(s.project_id) === projectId &&
        s.is_active !== false,
    )
    .sort((a, b) =>
      String(a.name).localeCompare(String(b.name)),
    );

  siteSelect.innerHTML =
    `<option value="">Select Site</option>` +
    projectSites
      .map(
        (s) =>
          `<option value="${s.id}">
            ${esc(s.name)} (${esc(s.site_code)})
          </option>`,
      )
      .join("");
}


async function saveVessel(id) {
  try {
    const projectId = Number(
      document.querySelector(`#editVesselProject_${id}`)?.value,
    );

    const siteId = Number(
      document.querySelector(`#editVesselSite_${id}`)?.value,
    );

    const name = document
      .querySelector(`#editVesselName_${id}`)
      ?.value.trim();

    const code = document
      .querySelector(`#editVesselCode_${id}`)
      ?.value.trim();

    const vesselType = document
      .querySelector(`#editVesselType_${id}`)
      ?.value;

    const threshold = Number(
      document.querySelector(`#editVesselThreshold_${id}`)?.value,
    );

    const isActive =
      document
        .querySelector(`#editVesselStatus_${id}`)
        ?.value === "true";

    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw Error("Please select a project.");
    }

    if (!Number.isInteger(siteId) || siteId <= 0) {
      throw Error("Please select a site.");
    }

    if (!name) {
      throw Error("Vessel name is required.");
    }

    if (!code) {
      throw Error("Vessel code is required.");
    }

    if (!vesselType) {
      throw Error("Please select a vessel type.");
    }

    if (!Number.isFinite(threshold) || threshold < 0) {
      throw Error("Invalid fuel threshold.");
    }

    const confirmed = await uiConfirm(
      `Save changes to vessel "${name}"?`,
    );

    if (!confirmed) return;

    await api(`/api/vessels/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        project_id: projectId,
        site_id: siteId,
        name,
        code,
        vessel_type: vesselType,
        is_active: isActive,
        fuel_threshold_litres: threshold,
      }),
    });

    message("Vessel updated successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function toggleVesselActive(id, currentlyActive) {
  const vessel = vessels.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!vessel) {
    message("Vessel not found.", "error");
    return;
  }

  const newStatus = !currentlyActive;

  const confirmed = await uiConfirm(
    `${newStatus ? "Activate" : "Deactivate"} vessel "${vessel.name}"?`,
  );

  if (!confirmed) return;

  try {
        await api(`/api/vessels/${id}`, {
          method: "PATCH",
          body: JSON.stringify({
            project_id: vessel.project_id,
            site_id: vessel.site_id,
            name: vessel.name,
            code: vessel.code,
            vessel_type: vessel.vessel_type,
            is_active: newStatus,
            fuel_threshold_litres:
              Number(vessel.fuel_threshold_litres || 0),
          }),
        });

    message(
      `Vessel "${vessel.name}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success",
    );

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// EQUIPMENT
// ============================================================

function addEquipment() {
  const tableEl = document.querySelector("#equipmentList table");
  if (!tableEl) return;

  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  if (tbody.querySelector(".new-equipment-row")) return;

  const vesselOptions = groupedVesselOptions(
    vessels.filter((v) => v.is_active !== false),
  );

  const row = document.createElement("tr");
  row.className = "new-equipment-row";

  row.innerHTML = `
    <td>New</td>

    <td>
      <select id="newEquipmentVessel">
        <option value="">Select Vessel</option>
        ${vesselOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        id="newEquipmentName"
        placeholder="Equipment name"
      />
    </td>

    <td>
      <input
        type="text"
        id="newEquipmentType"
        placeholder="Equipment type"
      />
    </td>

    <td>
      <input
        type="text"
        id="newEquipmentCode"
        placeholder="Equipment code"
      />
    </td>

    <td>
      <select id="newEquipmentStatus">
        <option value="true">Active</option>
        <option value="false">Inactive</option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveNewEquipment()">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  tbody.prepend(row);

  document.querySelector("#newEquipmentName")?.focus();
}


async function saveNewEquipment() {
  try {
    const vesselId = Number(
      document.querySelector("#newEquipmentVessel")?.value,
    );

    const name = document
      .querySelector("#newEquipmentName")
      ?.value.trim();

    const equipmentType = document
      .querySelector("#newEquipmentType")
      ?.value.trim();

    const code = document
      .querySelector("#newEquipmentCode")
      ?.value.trim();

    if (!Number.isInteger(vesselId) || vesselId <= 0) {
      throw Error("Please select a vessel.");
    }

    if (!name) {
      throw Error("Equipment name is required.");
    }

    if (!equipmentType) {
      throw Error("Equipment type is required.");
    }

    if (!code) {
      throw Error("Equipment code is required.");
    }

    await api("/api/equipment", {
      method: "POST",
      body: JSON.stringify({
        vessel_id: vesselId,
        name,
        equipment_type: equipmentType,
        code,
      }),
    });

    message("Equipment created successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function editEquipment(id) {
  const equipmentItem = equipment.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!equipmentItem) {
    message("Equipment not found.", "error");
    return;
  }

  const tableEl = document.querySelector("#equipmentList table");
  if (!tableEl) return;

  const rows = Array.from(
    tableEl.querySelectorAll("tbody tr"),
  );

  const row = rows.find(
    (r) => r.children[0]?.textContent.trim() === String(id),
  );

  if (!row) return;

  const vesselOptions = vessels
    .map(
      (v) =>
        `<option
          value="${v.id}"
          ${Number(v.id) === Number(equipmentItem.vessel_id) ? "selected" : ""}>
          ${esc(v.name)}
        </option>`,
    )
    .join("");

  row.innerHTML = `
    <td>${equipmentItem.id}</td>

    <td>
      <select
        class="master-inline-input"
        id="editEquipmentVessel_${id}">
        ${vesselOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editEquipmentName_${id}"
        value="${esc(equipmentItem.name || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editEquipmentType_${id}"
        value="${esc(equipmentItem.equipment_type || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editEquipmentCode_${id}"
        value="${esc(equipmentItem.code || "")}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editEquipmentStatus_${id}">
        <option value="true" ${equipmentItem.is_active ? "selected" : ""}>
          Active
        </option>
        <option value="false" ${!equipmentItem.is_active ? "selected" : ""}>
          Inactive
        </option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveEquipment(${id})">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  document
    .querySelector(`#editEquipmentName_${id}`)
    ?.focus();
}


async function saveEquipment(id) {
  try {
    const vesselId = Number(
      document.querySelector(`#editEquipmentVessel_${id}`)?.value,
    );

    const name = document
      .querySelector(`#editEquipmentName_${id}`)
      ?.value.trim();

    const equipmentType = document
      .querySelector(`#editEquipmentType_${id}`)
      ?.value.trim();

    const code = document
      .querySelector(`#editEquipmentCode_${id}`)
      ?.value.trim();

    const isActive =
      document
        .querySelector(`#editEquipmentStatus_${id}`)
        ?.value === "true";

    if (!Number.isInteger(vesselId) || vesselId <= 0) {
      throw Error("Please select a vessel.");
    }

    if (!name) {
      throw Error("Equipment name is required.");
    }

    if (!equipmentType) {
      throw Error("Equipment type is required.");
    }

    if (!code) {
      throw Error("Equipment code is required.");
    }

    const confirmed = await uiConfirm(
      `Save changes to equipment "${name}"?`,
    );

    if (!confirmed) return;

    await api(`/api/equipment/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        vessel_id: vesselId,
        name,
        equipment_type: equipmentType,
        code,
        is_active: isActive,
      }),
    });

    message("Equipment updated successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function toggleEquipmentActive(id, currentlyActive) {
  const equipmentItem = equipment.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!equipmentItem) {
    message("Equipment not found.", "error");
    return;
  }

  const newStatus = !currentlyActive;

  const confirmed = await uiConfirm(
    `${newStatus ? "Activate" : "Deactivate"} equipment "${equipmentItem.name}"?`,
  );

  if (!confirmed) return;

  try {
    await api(`/api/equipment/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        vessel_id: equipmentItem.vessel_id,
        name: equipmentItem.name,
        equipment_type: equipmentItem.equipment_type,
        code: equipmentItem.code,
        is_active: newStatus,
      }),
    });

    message(
      `Equipment "${equipmentItem.name}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success",
    );

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// ADMIN SHIFT MANAGEMENT
// ============================================================
async function loadAdminShifts() {
  try {
    if (me.role !== "ADMIN") {
      throw Error("Only an administrator can manage shifts.");
    }
    if (!await confirmAdminEditorDiscard()) return;

    const vesselId = $("adminShiftVessel").value;
    const query = params({
      from_date: $("adminShiftFrom").value,
      to_date: $("adminShiftTo").value,
      vessel_id: vesselId,
      shift_name: $("adminShiftName").value,
      shift_status: $("adminShiftStatus").value,
    });

    adminSelectedShift = undefined;
    $("adminShiftSearchStatus").textContent = "Searching shifts...";
    $("adminShiftDetails").classList.add("hidden");

    const shifts = await api(`/api/fuel/admin/shifts?${query}`);

    table(
      "adminShiftResults",
      ["Date", "Vessel", "Shift", "Status", ""],
      shifts.map((shift) => [
        esc(shift.shift_date),
        esc(
          vessels.find((item) => Number(item.id) === Number(shift.vessel_id))?.name ||
          `Vessel #${shift.vessel_id}`,
        ),
        esc(shift.shift_name),
        esc(shift.status),
        `<button class="btn btn-sm" onclick="viewAdminShift(${shift.id})">View</button>`,
      ]),
    );
    $("adminShiftSearchStatus").textContent = shifts.length
      ? `${shifts.length} shift${shifts.length === 1 ? "" : "s"} found.`
      : "No shifts match the selected filters.";
  } catch (e) {
    $("adminShiftSearchStatus").textContent = e.message;
    message(e.message, "error");
  }
}

async function viewAdminShift(shiftId, skipUnsavedPrompt = false) {
  try {
    if (me.role !== "ADMIN") {
      throw Error("Only an administrator can view shift management.");
    }
    if (!skipUnsavedPrompt && !await confirmAdminEditorDiscard()) return;

    const [report, engineEvents, soundings] = await Promise.all([
      api(`/api/fuel/shift/${shiftId}/report`),
      api(`/api/engine/events?shift_id=${shiftId}`),
      api(`/api/soundings?shift_id=${shiftId}`),
    ]);
    const shift = report.shift;
    adminSelectedShift = shift;
    adminFuelTransactions = report.transactions || [];
    const [outgoingTransfers, incomingTransfers] = await Promise.all([
      api(`/api/transfers?from_vessel_id=${shift.vessel_id}`),
      api(`/api/transfers?to_vessel_id=${shift.vessel_id}`),
    ]);
    const allTransfers = [...outgoingTransfers, ...incomingTransfers];
    $("adminShiftDetails").classList.remove("hidden");

    const vessel = vessels.find((item) => item.id === shift.vessel_id);
    const project = projects.find((item) => item.id === vessel?.project_id);
    const site = sites.find((item) => item.id === vessel?.site_id);
    const balance = report.balance;
    table("adminShiftSummary", ["Stored field", "Value"], [
      ["Date", esc(shift.shift_date)],
      ["Vessel", esc(vessel?.name || `Vessel #${shift.vessel_id}`)],
      ["Project", esc(project?.name || "-")],
      ["Site", esc(site?.name || "-")],
      ["Shift", esc(shift.shift_name)],
      ["Status", esc(shift.status)],
      ["Opening fuel", `${litres(shift.opening_fuel)} L`],
      ["Calculated closing fuel", `${litres(shift.calculated_closing_fuel)} L`],
      ["Calculated current balance", `${litres(balance.closing_fuel)} L`],
      ["Advancement", shift.advancement_m == null ? "—" : `${esc(shift.advancement_m)} m`],
      ["Dredging hours", shift.dredging_hours == null ? "—" : `${esc(shift.dredging_hours)} hr`],
      ["Created", esc(formatDateTime(shift.created_at))],
      ["Closed", esc(formatDateTime(shift.closed_at))],
    ]);
    $("adminShiftOperationalCard").classList.toggle("hidden", shift.status !== "OPEN");
    $("adminShiftCloseCard").classList.toggle("hidden", shift.status !== "OPEN");
    $("adminOpeningFuelCard").classList.toggle("hidden", shift.status !== "OPEN");
    $("adminOpeningFuelCurrent").value = shift.opening_fuel;
    $("adminOpeningFuelProposed").value = shift.opening_fuel;
    $("adminOpeningFuelReason").value = "";
    $("adminShiftAdvancement").value = shift.advancement_m ?? "";
    $("adminShiftDredgingHours").value = shift.dredging_hours ?? "";
    $("adminShiftDataReason").value = "";
    $("adminShiftCloseReason").value = "";

    const adminReversedIds = reversedLedgerIds(report.transactions);
    table(
      "adminShiftTransactions",
      ["Date", "Type", "Direction", "Quantity", "Balance effect", "Source / Reference", "Remarks", ""],
      (report.transactions || []).map((transaction) => [
        esc(formatDateTime(transaction.transaction_date)),
        esc(String(transaction.transaction_type).replaceAll("_", " ")),
        esc(transaction.adjustment_direction || "-"),
        ledgerQuantity(transaction),
        transaction.affects_balance === false
          ? "Recorded only"
          : esc(ledgerRowNote(transaction, adminReversedIds) || "Applied"),
        esc(
          transaction.fuel_source ||
          (transaction.source_vessel_id
            ? `Vessel #${transaction.source_vessel_id}`
            : transaction.reference_type
              ? `${transaction.reference_type} #${transaction.reference_id}`
              : "-"),
        ),
        esc(transaction.remarks || "-"),
        shift.status === "OPEN" &&
          isLedgerRowInEffect(transaction, adminReversedIds) &&
          transaction.transaction_type === "RECEIPT" &&
          !transaction.reference_type &&
          !transaction.reference_id
          ? `<button class="btn btn-sm" onclick="correctAdminReceipt(${transaction.id})">Correct receipt</button>`
          : shift.status === "OPEN" &&
              transaction.transaction_type === "ADJUSTMENT" &&
              !transaction.reference_type
            ? `<button class="btn btn-sm" onclick="correctAdminAdjustment(${transaction.id})">Correct adjustment</button>`
            : "—",
      ]),
    );
    adminEngineEvents = engineEvents;
    select(
      "adminEngineEquipment",
      equipment.filter((item) => Number(item.vessel_id) === Number(shift.vessel_id)),
    );
    const canManageEvents = shift.status === "OPEN";
    $("adminEngineManagement").classList.toggle("hidden", !canManageEvents);
    cancelAdminEngineEdit(true);
    table(
      "adminShiftEngineEvents",
      ["Equipment", "Start", "Stop", "Hours", "Consumption", "Remarks", "Actions"],
      engineEvents.map((event) => {
        const item = equipment.find((equipmentItem) => equipmentItem.id === event.equipment_id);
        const actions = canManageEvents
          ? `<button class="btn btn-sm" onclick="beginAdminEngineEdit(${event.id})">Edit</button> <button class="btn btn-sm btn-ghost" onclick="deleteAdminEngineEvent(${event.id})">Delete</button>`
          : "—";
        return [
          esc(item?.name || `Equipment #${event.equipment_id}`),
          esc(formatDateTime(event.start_time)),
          esc(formatDateTime(event.stop_time)),
          esc(event.hours_run),
          `${litres(event.consumption)} L`,
          esc(event.remarks || "-"),
          actions,
        ];
      }),
    );
    table(
      "adminShiftSoundings",
      ["Reported date", "Submitted", "Submitted by", "Attachment", "Actions"],
      soundings.map((sounding) => [
        esc(sounding.report_date),
        esc(formatDateTime(sounding.submitted_at)),
        esc(sounding.submitted_by_user_id),
        `<button class="btn btn-sm" onclick="viewShiftAttachment(${sounding.attachment_id})">#${sounding.attachment_id}</button>`,
        shift.status === "OPEN"
          ? `<button class="btn btn-sm" onclick="correctAdminSounding(${sounding.id})">Edit</button> <button class="btn btn-sm btn-ghost" onclick="deleteAdminSounding(${sounding.id})">Delete</button>`
          : "—",
      ]),
    );
    adminSoundings = soundings;
    $("adminSoundingAddButton").classList.toggle("hidden", shift.status !== "OPEN");
    $("adminReopenCard").classList.toggle("hidden", shift.status !== "CLOSED");
    $("adminShiftReason").value = "";
    const selectedTransfers = allTransfers.filter((transfer) =>
      Number(transfer.from_shift_id) === Number(shift.id) ||
      Number(transfer.to_shift_id) === Number(shift.id),
    );
    await loadAdminShiftSupplementary(
      shift,
      report,
      engineEvents,
      soundings,
      selectedTransfers,
    );
  } catch (e) {
    message(e.message, "error");
  }
}

async function loadAdminShiftSupplementary(
  shift,
  report,
  engineEvents,
  soundings,
  transfersForShift,
) {
  adminTransfers = transfersForShift;
  const [production, attachments, shiftAudit, transferNotes] = await Promise.all([
    api(`/api/production?shift_id=${shift.id}`),
    api(`/api/shifts/${shift.id}/attachments`),
    api(`/api/audit?shift_id=${shift.id}&limit=500`),
    Promise.all(transfersForShift.map(async (transfer) => ({
      transferId: transfer.id,
      attachments: await api(`/api/transfers/${transfer.id}/attachments`),
    }))),
  ]);

  adminProductionRecords = production;
  adminShiftAttachments = attachments;
  cancelAdminProduction(true);
  table(
    "adminShiftProduction",
    ["ID", "Date", "As-per", "True", "Variance", "Fuel rate", "Remarks", "Actions"],
    production.map((record) => [
      record.id,
      esc(record.production_date),
      f(record.as_per_qty),
      f(record.true_qty),
      f(Number(record.true_qty) - Number(record.as_per_qty)),
      litres(record.fuel_rate),
      esc(record.remarks || "-"),
      `<button class="btn btn-sm" onclick="beginAdminProductionEdit(${record.id})">Edit</button> <button class="btn btn-sm btn-ghost" onclick="deleteAdminProduction(${record.id})">Delete</button>`,
    ]),
  );

  table(
    "adminShiftAttachments",
    ["Type", "File", "Size", "Added", "" , "Actions"],
    attachments.map((attachment) => [
      esc(attachment.attachment_type),
      esc(attachment.original_filename),
      `${f(attachment.file_size / 1024)} KB`,
      esc(formatDateTime(attachment.created_at)),
      `<button class="btn btn-sm" onclick="viewShiftAttachment(${attachment.attachment_id})">View</button>`,
      `<button class="btn btn-sm btn-ghost" onclick="removeAdminShiftAttachment(${attachment.id})">Unlink</button>`,
    ]),
  );

  const notesByTransfer = new Map(
    transferNotes.map((item) => [item.transferId, item.attachments]),
  );
  table(
    "adminShiftTransfers",
    ["ID", "From vessel / shift", "To vessel / shift", "Initiated", "Received", "Loss", "Transfer date", "Status", "Lifecycle", "Notes", "Documents", "Actions"],
    transfersForShift.map((transfer) => {
      const documents = notesByTransfer.get(transfer.id) || [];
      const documentLinks = documents.length
        ? documents.map((note) => `<a href="#" onclick="viewShiftAttachment(${note.attachment_id}); return false;">#${note.attachment_id}</a>`).join(" ")
        : "-";
      const actionList = [];
      if (shift.status === "OPEN" && !["REJECTED", "VOIDED"].includes(transfer.status)) {
        actionList.push(`<button class="btn btn-sm" onclick="correctAdminTransfer(${transfer.id})">Correct</button>`);
      }
      if (!["REJECTED", "VOIDED"].includes(transfer.status)) {
        actionList.push(`<button class="btn btn-sm btn-danger" onclick="voidTransfer(${transfer.id})">Void</button>`);
      }
      const actions = actionList.join(" ") || "—";
      return [
        `#${transfer.id}`,
        `${esc(chartVesselName(transfer.from_vessel_id))} / #${transfer.from_shift_id}`,
        `${esc(chartVesselName(transfer.to_vessel_id))} / #${transfer.to_shift_id}`,
        `${litres(transfer.initiated_quantity)} L`,
        transfer.received_quantity == null ? "—" : `${litres(transfer.received_quantity)} L`,
        transfer.loss_quantity == null ? "—" : `${litres(transfer.loss_quantity)} L`,
        esc(formatDateTime(transfer.transfer_date)),
        statusPill(transfer.status),
        [
          ["Initiated", transfer.initiated_at, transfer.initiated_by_user_id],
          ["Received", transfer.received_at, transfer.received_by_user_id],
          ["Reviewed", transfer.reviewed_at, transfer.reviewed_by_user_id],
          ["Approved", transfer.approved_at, transfer.approved_by_user_id],
          ["Voided", transfer.voided_at, transfer.voided_by_user_id],
        ]
          .filter(([, at]) => at)
          .map(([label, at, userId]) => `<div class="muted">${label} ${esc(formatDateTime(at))} by ${esc(userDisplayName(userId))}</div>`)
          .join(""),
        esc([transfer.notes, transfer.manager_remark, transfer.void_reason && `Voided: ${transfer.void_reason}`].filter(Boolean).join(" · ") || "-"),
        documentLinks,
        actions,
      ];
    }),
  );

  renderAuditFeed("adminShiftAudit", shiftAudit, "No changes recorded for this shift yet.");
}

const adminActionsInFlight = new Set();

async function runAdminAction(key, action) {
  if (adminActionsInFlight.has(key)) {
    message("This operation is already in progress.", "info");
    return;
  }
  const actionName = key.split(":", 1)[0];
  const preserve =
    actionName === "saveAdminEngineEvent"
      ? "engine"
      : actionName === "saveAdminProduction"
        ? "production"
        : actionName === "saveAdminShiftOperationalData"
          ? "shift-operational"
          : actionName === "correctAdminOpeningFuel"
            ? "opening-fuel"
            : actionName === "closeAdminShift"
              ? "close-shift"
              : actionName === "reopenAdminShift"
                ? "reopen-shift"
                : null;
  if (!await confirmAdminEditorDiscard(preserve)) return;
  adminActionsInFlight.add(key);
  try {
    return await action();
  } finally {
    adminActionsInFlight.delete(key);
  }
}

async function removeAdminShiftAttachment(linkId) {
  try {
    if (me.role !== "ADMIN") throw Error("Only an administrator can unlink attachments.");
    const attachment = adminShiftAttachments.find((item) => item.id === linkId);
    if (!attachment) throw Error("Shift attachment not found.");
    if (attachment.attachment_type === "SOUNDING") {
      throw Error("Manage sounding attachments through the sounding record.");
    }
    const reason = await uiPrompt(`Reason for unlinking ${attachment.original_filename}:`);
    if (reason === null) return;
    if (!reason.trim()) throw Error("Enter a correction reason.");
    if (!await uiConfirm(`Unlink ${attachment.original_filename} from Shift #${attachment.shift_id}? The file will be retained.\n\nReason: ${reason.trim()}`)) return;
    await api(`/api/shifts/${attachment.shift_id}/attachments/${attachment.id}`, {
      method: "DELETE",
      body: JSON.stringify({ reason: reason.trim() }),
    });
    await viewAdminShift(adminSelectedShift.id);
    message("Attachment unlinked; shared file retained.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function createAdminSounding() {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Soundings can only be added by an administrator to an OPEN shift.");
    }
    const attachmentText = await uiPrompt("Attachment ID for the uploaded sounding image:");
    if (attachmentText === null) return;
    const attachmentId = Number(attachmentText);
    if (!Number.isInteger(attachmentId) || attachmentId <= 0) {
      throw Error("Enter a valid attachment ID.");
    }
    await api(`/api/soundings/admin/${adminSelectedShift.id}`, {
      method: "POST",
      body: JSON.stringify({ attachment_id: attachmentId }),
    });
    await viewAdminShift(adminSelectedShift.id);
    message("Sounding added.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function correctAdminSounding(soundingId) {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Soundings can only be corrected by an administrator on an OPEN shift.");
    }
    const sounding = adminSoundings.find((item) => item.id === soundingId);
    if (!sounding) throw Error("Sounding not found for the selected shift.");
    const attachmentText = await uiPrompt("Replacement sounding image attachment ID:", sounding.attachment_id);
    if (attachmentText === null) return;
    const attachmentId = Number(attachmentText);
    if (!Number.isInteger(attachmentId) || attachmentId <= 0) {
      throw Error("Enter a valid attachment ID.");
    }
    const reason = await uiPrompt("Correction reason:");
    if (reason === null) return;
    if (!reason.trim()) throw Error("Enter a correction reason.");
    if (!await uiConfirm(`Change sounding #${sounding.id} attachment #${sounding.attachment_id} to #${attachmentId}?\n\nReason: ${reason.trim()}`)) return;
    await api(`/api/soundings/admin/${adminSelectedShift.id}/${sounding.id}`, {
      method: "PUT",
      body: JSON.stringify({ attachment_id: attachmentId, reason: reason.trim() }),
    });
    await viewAdminShift(adminSelectedShift.id);
    message("Sounding attachment corrected.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function deleteAdminSounding(soundingId) {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Soundings can only be deleted by an administrator on an OPEN shift.");
    }
    const sounding = adminSoundings.find((item) => item.id === soundingId);
    if (!sounding) throw Error("Sounding not found for the selected shift.");
    const reason = await uiPrompt(`Correction reason for deleting sounding #${sounding.id}:`);
    if (reason === null) return;
    if (!reason.trim()) throw Error("Enter a correction reason.");
    if (!await uiConfirm(`Delete sounding #${sounding.id}? The attachment file will be retained.\n\nReason: ${reason.trim()}`)) return;
    await api(`/api/soundings/admin/${adminSelectedShift.id}/${sounding.id}`, {
      method: "DELETE",
      body: JSON.stringify({ reason: reason.trim() }),
    });
    await viewAdminShift(adminSelectedShift.id);
    message("Sounding deleted.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

function adminDateTimeInput(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

function calculateAdminEngineRate() {
  const start = new Date($("adminEngineStart").value);
  const stop = new Date($("adminEngineStop").value);
  const consumption = Number($("adminEngineConsumption").value);
  const hours = (stop - start) / 3600000;
  $("adminEngineRate").value =
    Number.isFinite(hours) && hours > 0 && consumption > 0
      ? (consumption / hours).toFixed(3)
      : "";
}

async function cancelAdminEngineEdit(force = false) {
  const editor = $("adminEngineEditor");
  const hasValues = [
    $("adminEngineStart").value,
    $("adminEngineStop").value,
    $("adminEngineConsumption").value,
    $("adminEngineRemarks").value,
    $("adminEngineReason").value,
  ].some((value) => value !== "");
  if (
    !force &&
    !editor.classList.contains("hidden") &&
    hasValues &&
    !(await uiConfirm("You have unsaved engine event changes. Discard them?", { title: "Discard unsaved changes?", confirmLabel: "Discard", danger: true }))
  ) {
    return false;
  }
  adminEditingEngineEventId = null;
  editor.classList.add("hidden");
  $("adminEngineReasonWrap").classList.add("hidden");
  $("adminEngineEditorTitle").textContent = "Add engine event";
  $("adminEngineSaveButton").textContent = "Save Engine Event";
  $("adminEngineStart").value = "";
  $("adminEngineStop").value = "";
  $("adminEngineConsumption").value = "";
  $("adminEngineRate").value = "";
  $("adminEngineRemarks").value = "";
  $("adminEngineReason").value = "";
  return true;
}

async function confirmAdminEditorDiscard(preserve = null) {
  const shift = adminSelectedShift;
  const numberChanged = (inputId, storedValue) => {
    const value = $(inputId).value;
    if (value === "") return storedValue != null;
    return storedValue == null || Number(value) !== Number(storedValue);
  };
  const operationalDirty =
    numberChanged("adminShiftAdvancement", shift?.advancement_m) ||
    numberChanged("adminShiftDredgingHours", shift?.dredging_hours) ||
    Boolean($("adminShiftDataReason").value.trim());
  const openingDirty =
    numberChanged("adminOpeningFuelProposed", shift?.opening_fuel) ||
    Boolean($("adminOpeningFuelReason").value.trim());
  const closeDirty = Boolean($("adminShiftCloseReason").value.trim());
  const reopenDirty = Boolean($("adminShiftReason").value.trim());
  const dirtyShiftEditors = [
    preserve !== "shift-operational" && operationalDirty ? "operational data" : null,
    preserve !== "opening-fuel" && openingDirty ? "opening fuel" : null,
    preserve !== "close-shift" && closeDirty ? "close reason" : null,
    preserve !== "reopen-shift" && reopenDirty ? "reopen reason" : null,
  ].filter(Boolean);
  if (
    dirtyShiftEditors.length &&
    !(await uiConfirm(`You have unsaved ${dirtyShiftEditors.join(", ")}. Discard these changes?`, { title: "Discard unsaved changes?", confirmLabel: "Discard", danger: true }))
  ) {
    return false;
  }

  const productionEditor = $("adminProductionEditor");
  const productionHasValues = [
    $("adminProductionAs").value,
    $("adminProductionTrue").value,
    $("adminProductionFuelRate").value,
    $("adminProductionRemarks").value,
    $("adminProductionReason").value,
  ].some((value) => value !== "");
  if (
    preserve !== "production" &&
    !productionEditor.classList.contains("hidden") &&
    productionHasValues &&
    !(await uiConfirm("You have unsaved production record changes. Discard them?", { title: "Discard unsaved changes?", confirmLabel: "Discard", danger: true }))
  ) {
    return false;
  }

  const engineEditor = $("adminEngineEditor");
  const engineHasValues = [
    $("adminEngineStart").value,
    $("adminEngineStop").value,
    $("adminEngineConsumption").value,
    $("adminEngineRemarks").value,
    $("adminEngineReason").value,
  ].some((value) => value !== "");
  if (
    preserve !== "engine" &&
    !engineEditor.classList.contains("hidden") &&
    engineHasValues &&
    !(await uiConfirm("You have unsaved engine event changes. Discard them?", { title: "Discard unsaved changes?", confirmLabel: "Discard", danger: true }))
  ) {
    return false;
  }

  if (preserve !== "production") cancelAdminProduction(true);
  if (preserve !== "engine") cancelAdminEngineEdit(true);
  if (preserve !== "shift-operational") {
    $("adminShiftAdvancement").value = shift?.advancement_m ?? "";
    $("adminShiftDredgingHours").value = shift?.dredging_hours ?? "";
    $("adminShiftDataReason").value = "";
  }
  if (preserve !== "opening-fuel") {
    $("adminOpeningFuelProposed").value = shift?.opening_fuel ?? "";
    $("adminOpeningFuelReason").value = "";
  }
  if (preserve !== "close-shift") $("adminShiftCloseReason").value = "";
  if (preserve !== "reopen-shift") $("adminShiftReason").value = "";
  return true;
}

async function beginAdminEngineCreate() {
  if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
    message("Engine events can only be added by an administrator to an OPEN shift.", "error");
    return;
  }
  if (!await confirmAdminEditorDiscard()) return;
  await cancelAdminEngineEdit();
  $("adminEngineEditor").classList.remove("hidden");
  $("adminEngineEquipment").value = $("adminEngineEquipment").options[0]?.value || "";
}

async function beginAdminEngineEdit(eventId) {
  if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
    message("Engine events can only be edited by an administrator on an OPEN shift.", "error");
    return;
  }
  const event = adminEngineEvents.find((item) => item.id === eventId);
  if (!event) {
    message("Engine event not found in the selected shift.", "error");
    return;
  }
  if (!await confirmAdminEditorDiscard()) return;

  adminEditingEngineEventId = event.id;
  $("adminEngineEquipment").value = String(event.equipment_id);
  $("adminEngineStart").value = adminDateTimeInput(event.start_time);
  $("adminEngineStop").value = adminDateTimeInput(event.stop_time);
  $("adminEngineConsumption").value = event.consumption;
  $("adminEngineRemarks").value = event.remarks || "";
  $("adminEngineReason").value = "";
  $("adminEngineReasonWrap").classList.remove("hidden");
  $("adminEngineEditorTitle").textContent = `Edit engine event #${event.id}`;
  $("adminEngineSaveButton").textContent = "Save Correction";
  $("adminEngineEditor").classList.remove("hidden");
  calculateAdminEngineRate();
}

async function saveAdminEngineEvent() {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Engine events can only be changed by an administrator on an OPEN shift.");
    }
    const equipmentId = Number($("adminEngineEquipment").value);
    const start = new Date($("adminEngineStart").value);
    const stop = new Date($("adminEngineStop").value);
    const consumption = Number($("adminEngineConsumption").value);
    if (!equipmentId) throw Error("Select equipment.");
    if (Number.isNaN(start.getTime()) || Number.isNaN(stop.getTime())) {
      throw Error("Enter valid start and stop times.");
    }
    if (stop <= start) throw Error("Stop time must be after start time.");
    if (!Number.isFinite(consumption) || consumption <= 0) {
      throw Error("Engine consumption must be greater than zero.");
    }

    const hours = (stop - start) / 3600000;
    const payload = {
      equipment_id: equipmentId,
      start_time: start.toISOString(),
      stop_time: stop.toISOString(),
      lph_rate: Number((consumption / hours).toFixed(3)),
      consumption,
      remarks: $("adminEngineRemarks").value.trim() || null,
      reconcile_downstream: true,
    };
    let successMessage;
    if (adminEditingEngineEventId !== null) {
      const reason = $("adminEngineReason").value.trim();
      if (!reason) throw Error("Enter a correction reason.");
      const oldEvent = adminEngineEvents.find(
        (event) => event.id === adminEditingEngineEventId,
      );
      if (!oldEvent) throw Error("Engine event not found in the selected shift.");
      const oldEquipment = equipment.find(
        (item) => Number(item.id) === Number(oldEvent.equipment_id),
      )?.name || `Equipment #${oldEvent.equipment_id}`;
      const newEquipment = equipment.find(
        (item) => Number(item.id) === equipmentId,
      )?.name || `Equipment #${equipmentId}`;
      payload.reason = reason;
      const saved = await confirmWithImpact({
        title: "Correct engine event",
        url: `/api/engine/shift/${adminSelectedShift.id}/events/${adminEditingEngineEventId}`,
        method: "PUT",
        body: payload,
        changes: [
          ["Equipment", oldEquipment, newEquipment],
          ["Start", formatDateTime(oldEvent.start_time), formatDateTime(start.toISOString())],
          ["Stop", formatDateTime(oldEvent.stop_time), formatDateTime(stop.toISOString())],
          ["Consumption", `${litres(oldEvent.consumption)} L`, `${litres(consumption)} L`],
          ["Remarks", oldEvent.remarks || "—", $("adminEngineRemarks").value.trim() || "—"],
        ],
        reason,
      });
      if (!saved) return;
      successMessage = "Engine event correction saved.";
    } else {
      payload.shift_id = adminSelectedShift.id;
      const equipmentName = equipment.find((item) => Number(item.id) === equipmentId)?.name || `Equipment #${equipmentId}`;
      const saved = await confirmWithImpact({
        title: "Add engine event",
        url: `/api/engine/shift/${adminSelectedShift.id}/events`,
        body: payload,
        intro: `${equipmentName}: ${formatDateTime(start.toISOString())} to ${formatDateTime(stop.toISOString())}, ${litres(consumption)} L.`,
        confirmLabel: "Add event",
      });
      if (!saved) return;
      successMessage = "Engine event added.";
    }

    const shiftId = adminSelectedShift.id;
    cancelAdminEngineEdit(true);
    await viewAdminShift(shiftId, true);
    message(successMessage, "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function deleteAdminEngineEvent(eventId) {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Engine events can only be deleted by an administrator on an OPEN shift.");
    }
    const event = adminEngineEvents.find((item) => item.id === eventId);
    if (!event) throw Error("Engine event not found in the selected shift.");

    const equipmentName = equipment.find((item) => Number(item.id) === Number(event.equipment_id))?.name || `Equipment #${event.equipment_id}`;
    const form = await openDialog({
      title: "Delete engine event",
      message: `${equipmentName}: ${formatDateTime(event.start_time)} to ${formatDateTime(event.stop_time)}, ${litres(event.consumption)} L.`,
      fields: [{ name: "reason", label: "Reason for deleting", type: "textarea", required: true, rows: 2 }],
      confirmLabel: "Continue",
    });
    if (!form) return;
    const reason = form.reason.trim();
    const deleted = await confirmWithImpact({
      title: "Delete engine event",
      url: `/api/engine/shift/${adminSelectedShift.id}/events/${event.id}`,
      method: "DELETE",
      body: { reason, reconcile_downstream: true },
      intro: `${equipmentName}: ${litres(event.consumption)} L will be removed from this shift.`,
      reason,
      confirmLabel: "Delete event",
      danger: true,
    });
    if (!deleted) return;
    await viewAdminShift(adminSelectedShift.id);
    message("Engine event deleted.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function saveAdminShiftOperationalData() {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Operational data can only be corrected by an administrator on an OPEN shift.");
    }
    const reason = $("adminShiftDataReason").value.trim();
    if (!reason) throw Error("Enter a correction reason.");
    const advancement = $("adminShiftAdvancement").value;
    const dredgingHours = $("adminShiftDredgingHours").value;
    const advancementValue = advancement === "" ? null : Number(advancement);
    const dredgingValue = dredgingHours === "" ? null : Number(dredgingHours);
    if (advancementValue !== null && (!Number.isFinite(advancementValue) || advancementValue < 0)) {
      throw Error("Advancement must be a non-negative number.");
    }
    if (dredgingValue !== null && (!Number.isFinite(dredgingValue) || dredgingValue < 0)) {
      throw Error("Dredging hours must be a non-negative number.");
    }

    const shift = adminSelectedShift;
    const confirmation =
      `Correct Shift #${shift.id}?\n` +
      `Advancement: ${shift.advancement_m ?? "—"} → ${advancementValue ?? "—"}\n` +
      `Dredging hours: ${shift.dredging_hours ?? "—"} → ${dredgingValue ?? "—"}\n` +
      `Reason: ${reason}`;
    if (!await uiConfirm(confirmation)) return;

    await api(`/api/fuel/admin/shift/${shift.id}/operational-data`, {
      method: "PUT",
      body: JSON.stringify({
        advancement_m: advancementValue,
        dredging_hours: dredgingValue,
        reason,
      }),
    });
    await viewAdminShift(shift.id, true);
    message("Shift operational data corrected.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function correctAdminOpeningFuel() {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Opening fuel can only be corrected by an administrator on an OPEN shift.");
    }
    const openingFuel = Number($("adminOpeningFuelProposed").value);
    const reason = $("adminOpeningFuelReason").value.trim();
    if (!Number.isFinite(openingFuel) || openingFuel < 0) {
      throw Error("Opening fuel must be a non-negative number.");
    }
    if (!reason) throw Error("Enter a correction reason.");
    const shift = adminSelectedShift;
    const saved = await confirmWithImpact({
      title: "Correct opening fuel",
      url: `/api/fuel/admin/shift/${shift.id}/opening`,
      method: "PATCH",
      body: { opening_fuel: openingFuel, reason },
      changes: [["Opening fuel", `${litres(shift.opening_fuel)} L`, `${litres(openingFuel)} L`]],
      reason,
    });
    if (!saved) return;
    await viewAdminShift(shift.id, true);
    message("Opening fuel corrected and downstream shift balances reconciled.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function closeAdminShift() {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Only an administrator can close an OPEN shift here.");
    }
    const reason = $("adminShiftCloseReason").value.trim();
    if (!reason) throw Error("Enter a closing reason.");
    const shift = adminSelectedShift;
    if (!await uiConfirm(`Close Shift #${shift.id} (${shift.shift_name}, ${shift.shift_date})?\n\nReason: ${reason}`)) {
      return;
    }
    await api(`/api/fuel/admin/shift/${shift.id}/close`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
    await viewAdminShift(shift.id, true);
    message("Shift closed after backend validation.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function cancelAdminProduction(force = false) {
  const editor = $("adminProductionEditor");
  const hasValues = [
    $("adminProductionAs").value,
    $("adminProductionTrue").value,
    $("adminProductionFuelRate").value,
    $("adminProductionRemarks").value,
    $("adminProductionReason").value,
  ].some((value) => value !== "");
  if (!force && !editor.classList.contains("hidden") && hasValues && !(await uiConfirm("Discard this production record edit?", { title: "Discard unsaved changes?", confirmLabel: "Discard", danger: true }))) {
    return false;
  }
  adminEditingProductionId = null;
  editor.classList.add("hidden");
  $("adminProductionReasonWrap").classList.add("hidden");
  $("adminProductionEditorTitle").textContent = "Add production record";
  $("adminProductionSaveButton").textContent = "Save";
  $("adminProductionAs").value = "";
  $("adminProductionTrue").value = "";
  $("adminProductionFuelRate").value = "";
  $("adminProductionRemarks").value = "";
  $("adminProductionReason").value = "";
  return true;
}

async function beginAdminProductionCreate() {
  if (me.role !== "ADMIN" || !adminSelectedShift) {
    message("Select a shift before adding production.", "error");
    return;
  }
  if (!await confirmAdminEditorDiscard()) return;
  cancelAdminProduction(true);
  $("adminProductionEditor").classList.remove("hidden");
}

async function beginAdminProductionEdit(productionId) {
  if (me.role !== "ADMIN") {
    message("Only an administrator can edit production records.", "error");
    return;
  }
  const record = adminProductionRecords.find((item) => item.id === productionId);
  if (!record) {
    message("Production record not found for this shift.", "error");
    return;
  }
  if (!await confirmAdminEditorDiscard()) return;
  cancelAdminProduction(true);
  adminEditingProductionId = record.id;
  $("adminProductionAs").value = record.as_per_qty;
  $("adminProductionTrue").value = record.true_qty;
  $("adminProductionFuelRate").value = record.fuel_rate ?? "";
  $("adminProductionRemarks").value = record.remarks || "";
  $("adminProductionReasonWrap").classList.remove("hidden");
  $("adminProductionEditorTitle").textContent = `Edit production record #${record.id}`;
  $("adminProductionSaveButton").textContent = "Save Correction";
  $("adminProductionEditor").classList.remove("hidden");
}

async function saveAdminProduction() {
  try {
    if (me.role !== "ADMIN" || !adminSelectedShift) {
      throw Error("Select a shift before saving production.");
    }
    const asPer = Number($("adminProductionAs").value);
    const trueQuantity = Number($("adminProductionTrue").value);
    const fuelRateText = $("adminProductionFuelRate").value;
    const fuelRate = fuelRateText === "" ? null : Number(fuelRateText);
    if (!Number.isFinite(asPer) || asPer < 0 || !Number.isFinite(trueQuantity) || trueQuantity < 0) {
      throw Error("Production quantities must be non-negative numbers.");
    }
    if (fuelRate !== null && (!Number.isFinite(fuelRate) || fuelRate < 0)) {
      throw Error("Fuel rate must be a non-negative number.");
    }

    const isEditing = adminEditingProductionId !== null;
    const payload = {
      as_per_qty: asPer,
      true_qty: trueQuantity,
      fuel_rate: fuelRate,
      remarks: $("adminProductionRemarks").value.trim() || null,
    };
    if (isEditing) {
      const reason = $("adminProductionReason").value.trim();
      if (!reason) throw Error("Enter a correction reason.");
      const oldRecord = adminProductionRecords.find(
        (record) => record.id === adminEditingProductionId,
      );
      if (!oldRecord) throw Error("Production record not found for this shift.");
      if (!await uiConfirm(
        `Correct production record #${oldRecord.id}?\n` +
        `As-per: ${oldRecord.as_per_qty} → ${asPer}\n` +
        `True: ${oldRecord.true_qty} → ${trueQuantity}\n` +
        `Fuel rate: ${oldRecord.fuel_rate ?? "—"} → ${fuelRate ?? "—"}\n` +
        `Remarks: ${oldRecord.remarks || "—"} → ${$("adminProductionRemarks").value.trim() || "—"}\n\n` +
        `Reason: ${reason}`,
      )) return;
      payload.reason = reason;
      await api(`/api/production/admin/${adminEditingProductionId}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
    } else {
      const vessel = vessels.find((item) => Number(item.id) === Number(adminSelectedShift.vessel_id));
      if (!vessel) throw Error("Shift vessel not found.");
      await api("/api/production/admin", {
        method: "POST",
        body: JSON.stringify({
          ...payload,
          project_id: vessel.project_id,
          vessel_id: adminSelectedShift.vessel_id,
          shift_id: adminSelectedShift.id,
          production_date: adminSelectedShift.shift_date,
        }),
      });
    }
    const shiftId = adminSelectedShift.id;
    await viewAdminShift(shiftId, true);
    message(isEditing ? "Production record corrected." : "Production record added.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function deleteAdminProduction(productionId) {
  try {
    if (me.role !== "ADMIN") throw Error("Only an administrator can delete production records.");
    const record = adminProductionRecords.find((item) => item.id === productionId);
    if (!record) throw Error("Production record not found for this shift.");
    const reason = await uiPrompt(`Correction reason for deleting production record #${record.id}:`);
    if (reason === null) return;
    if (!reason.trim()) throw Error("Enter a correction reason.");
    if (!await uiConfirm(`Delete production record #${record.id} (${record.production_date})?\n\nReason: ${reason.trim()}`)) return;
    await api(`/api/production/admin/${record.id}`, {
      method: "DELETE",
      body: JSON.stringify({ reason: reason.trim() }),
    });
    await viewAdminShift(adminSelectedShift.id);
    message("Production record deleted.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function correctAdminReceipt(transactionId) {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Receipts can only be corrected by an administrator on an OPEN shift.");
    }
    const transaction = adminFuelTransactions.find((item) => item.id === transactionId);
    if (
      !transaction ||
      transaction.transaction_type !== "RECEIPT" ||
      transaction.reference_type != null ||
      transaction.reference_id != null ||
      !isLedgerRowInEffect(transaction, reversedLedgerIds(adminFuelTransactions))
    ) {
      throw Error("Only a standalone receipt for the selected shift can be corrected.");
    }

    const sourceOptions = [["", "Other / manual source"]].concat(
      vessels
        .filter((v) => v.type === "Tanker" || Number(v.id) === Number(transaction.source_vessel_id))
        .filter((v) => Number(v.id) !== Number(adminSelectedShift.vessel_id))
        .map((v) => [String(v.id), v.name]),
    );
    const form = await openDialog({
      title: "Correct fuel receipt",
      fields: [
        { name: "quantity", label: "Quantity (L)", type: "number", min: 0, step: "0.001", required: true, value: transaction.quantity,
          validate: (value) => (value <= 0 ? "Quantity must be greater than zero." : "") },
        { name: "source", label: "Received from", type: "select", options: sourceOptions, value: transaction.source_vessel_id ?? "" },
        { name: "fuelSource", label: "Source name (for a manual source)", value: transaction.fuel_source || "",
          validate: (value, values) => (!values.source && !value.trim() ? "Enter where the fuel came from." : "") },
        { name: "remarks", label: "Remarks", value: transaction.remarks || "" },
        { name: "reason", label: "Reason for the correction", type: "textarea", required: true, rows: 2 },
      ],
      confirmLabel: "Preview correction",
    });
    if (!form) return;
    const sourceVesselId = form.source ? Number(form.source) : null;
    const oldSource = transaction.source_vessel_id ? vesselNameById(transaction.source_vessel_id) : transaction.fuel_source || "Manual source";
    const newSource = sourceVesselId ? vesselNameById(sourceVesselId) : form.fuelSource.trim() || "Manual source";

    const saved = await confirmWithImpact({
      title: "Correct fuel receipt",
      url: `/api/fuel/admin/receipts/${transaction.id}/correct`,
      body: {
        quantity: form.quantity,
        source_vessel_id: sourceVesselId,
        fuel_source: sourceVesselId ? null : form.fuelSource.trim() || null,
        remarks: form.remarks.trim() || null,
        reason: form.reason.trim(),
        reconcile_downstream: true,
      },
      changes: [
        ["Quantity", `${litres(transaction.quantity)} L`, `${litres(form.quantity)} L`],
        ["Received from", oldSource, newSource],
        ["Remarks", transaction.remarks || "—", form.remarks.trim() || "—"],
      ],
      reason: form.reason.trim(),
    });
    if (!saved) return;
    await viewAdminShift(adminSelectedShift.id, true);
    message("Receipt corrected and balances recalculated.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function correctAdminAdjustment(transactionId) {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Adjustments can only be corrected by an administrator on an OPEN shift.");
    }
    const transaction = adminFuelTransactions.find((item) => item.id === transactionId);
    if (!transaction) throw Error("Adjustment transaction not found.");
    const form = await openDialog({
      title: "Correct adjustment",
      fields: [
        { name: "direction", label: "Direction", type: "select", value: transaction.adjustment_direction || "IN",
          options: [["IN", "Add fuel (IN)"], ["OUT", "Remove fuel (OUT)"]] },
        { name: "quantity", label: "Quantity (L)", type: "number", min: 0, step: "0.001", required: true, value: transaction.quantity,
          validate: (value) => (value <= 0 ? "Quantity must be greater than zero." : "") },
        { name: "reason", label: "Reason for the correction", type: "textarea", required: true, rows: 2 },
      ],
      confirmLabel: "Preview correction",
    });
    if (!form) return;
    const directionLabel = (d) => (d === "OUT" ? "Remove" : "Add");
    const saved = await confirmWithImpact({
      title: "Correct adjustment",
      url: `/api/fuel/admin/adjustments/${transaction.id}/correct`,
      body: { quantity: form.quantity, direction: form.direction, reason: form.reason.trim(), reconcile_downstream: true },
      changes: [
        ["Adjustment", `${directionLabel(transaction.adjustment_direction)} ${litres(transaction.quantity)} L`, `${directionLabel(form.direction)} ${litres(form.quantity)} L`],
      ],
      reason: form.reason.trim(),
    });
    if (!saved) return;
    await viewAdminShift(adminSelectedShift.id);
    message("Adjustment corrected and balances recalculated.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function correctAdminTransfer(transferId) {
  try {
    if (me.role !== "ADMIN" || adminSelectedShift?.status !== "OPEN") {
      throw Error("Transfer corrections require an administrator and an OPEN selected shift.");
    }
    const transfer = adminTransfers.find((item) => item.id === transferId);
    if (!transfer) throw Error("Transfer not found for this shift.");
    const hasReceipt = transfer.status !== "INITIATED";
    const fields = [
      { name: "initiated", label: "Quantity sent (L)", type: "number", min: 0, step: "0.001", required: true, value: transfer.initiated_quantity,
        validate: (value) => (value <= 0 ? "Quantity must be greater than zero." : "") },
    ];
    if (hasReceipt) {
      fields.push({ name: "received", label: "Quantity received (L)", type: "number", min: 0, step: "0.001", required: true, value: transfer.received_quantity,
        validate: (value, values) => (value < 0 ? "Cannot be negative." : value > values.initiated ? "Received cannot be more than sent." : "") });
    }
    fields.push(
      { name: "notes", label: "Notes", value: transfer.notes || "" },
      { name: "reason", label: "Reason for the correction", type: "textarea", required: true, rows: 2 },
    );
    const form = await openDialog({
      title: `Correct transfer #${transfer.id}`,
      message: `${vesselNameById(transfer.from_vessel_id)} → ${vesselNameById(transfer.to_vessel_id)} · ${statusLabel(transfer.status)}`,
      fields,
      confirmLabel: "Preview correction",
    });
    if (!form) return;
    const unchanged =
      Number(form.initiated) === Number(transfer.initiated_quantity) &&
      (!hasReceipt || Number(form.received) === Number(transfer.received_quantity)) &&
      form.notes.trim() === (transfer.notes || "").trim();
    if (unchanged) throw Error("Nothing was changed.");

    const payload = { initiated_quantity: form.initiated, notes: form.notes, reason: form.reason.trim(), reconcile_downstream: true };
    if (hasReceipt) payload.received_quantity = form.received;
    const saved = await confirmWithImpact({
      title: `Correct transfer #${transfer.id}`,
      url: `/api/transfers/admin/${transfer.id}/correct`,
      body: payload,
      changes: [
        ["Sent", `${litres(transfer.initiated_quantity)} L`, `${litres(form.initiated)} L`],
        ...(hasReceipt ? [["Received", `${litres(transfer.received_quantity)} L`, `${litres(form.received)} L`]] : []),
        ["Notes", transfer.notes || "—", form.notes.trim() || "—"],
      ],
      reason: form.reason.trim(),
    });
    if (!saved) return;
    await viewAdminShift(adminSelectedShift.id);
    message("Transfer corrected and balances recalculated.", "success");
  } catch (e) {
    message(e.message, "error");
  }
}

async function reopenAdminShift() {
  try {
    if (me.role !== "ADMIN") {
      throw Error("Only an administrator can reopen shifts.");
    }
    if (!adminSelectedShift || adminSelectedShift.status !== "CLOSED") {
      throw Error("Only a closed shift can be reopened.");
    }

    const reason = $("adminShiftReason").value.trim();
    if (!reason) throw Error("Enter a correction reason.");

    const shift = adminSelectedShift;
    const vessel = vessels.find((item) => item.id === shift.vessel_id);
    const label = `${vessel?.name || `Vessel #${shift.vessel_id}`} · ${shift.shift_date} · ${shift.shift_name}`;
    if (!await uiConfirm(`Reopen ${label}?\n\nReason: ${reason}`)) return;

    await api(`/api/fuel/shift/${shift.id}/reopen`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
    $("adminShiftReason").value = "";
    message("Shift reopened. Existing fuel transactions and transfer balances were not changed.", "success");
    await loadAdminShifts();
    await viewAdminShift(shift.id, true);
  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// AUDIT LOG: readable timeline
// ------------------------------------------------------------
// The backend returns each audit row with `category`, `user_name`,
// a `context` object (vessel, shift, transfer, equipment names) and
// `refs` (names for ids found in the stored values). This module turns
// that into one plain-language sentence per entry, a table of the
// fields that actually changed, and keeps the raw JSON in an expander.
// ============================================================

let auditOffset = 0;
const AUDIT_PAGE_SIZE = 50;
let auditUsersLoaded = false;

const AUDIT_CATEGORY_META = {
  shifts: { label: "Shift", tone: "blue" },
  fuel: { label: "Fuel", tone: "green" },
  engine: { label: "Engine", tone: "" },
  transfers: { label: "Transfer", tone: "violet" },
  issues: { label: "Fuel issue", tone: "yellow" },
  soundings: { label: "Sounding", tone: "" },
  production: { label: "Production", tone: "" },
  files: { label: "File", tone: "" },
  masters: { label: "Setup", tone: "" },
  users: { label: "Users", tone: "yellow" },
  iot: { label: "IoT", tone: "" },
  system: { label: "System", tone: "" },
  other: { label: "Other", tone: "" },
};

// Fixes made after the fact; they get an extra red "Correction" badge.
const AUDIT_CORRECTIONS = new Set([
  "REOPEN_SHIFT", "CORRECT_FUEL_RECEIPT",
  "CORRECT_ADJUSTMENT", "CORRECT_OPENING_FUEL", "CORRECT_SHIFT_OPENING_FUEL",
  "UPDATE_ENGINE_EVENT", "DELETE_ENGINE_EVENT", "CORRECT_TRANSFER",
  "CORRECT_APPROVED_TRANSFER", "VOID_TRANSFER", "RECORD_BALANCE_NEUTRAL_TRANSFER_LEDGER",
  "UPDATE_SOUNDING", "DELETE_SOUNDING", "UPDATE_PRODUCTION_RECORD",
  "DELETE_PRODUCTION_RECORD", "DELETE_ATTACHMENT", "REMOVE_SHIFT_ATTACHMENT_LINK",
]);

// field -> [label, kind]. Kinds drive formatting; unknown fields fall back
// to a humanised name and plain text.
const AUDIT_FIELDS = {
  opening_fuel: ["Opening fuel", "litres"],
  calculated_closing_fuel: ["Closing fuel", "litres"],
  quantity: ["Quantity", "litres"],
  initiated_quantity: ["Quantity sent", "litres"],
  received_quantity: ["Quantity received", "litres"],
  loss_quantity: ["Loss in transfer", "litres"],
  consumption: ["Fuel used", "litres"],
  fuel_threshold_litres: ["Low-fuel alert level", "litres"],
  hours_run: ["Hours run", "hours"],
  dredging_hours: ["Dredging hours", "hours"],
  lph_rate: ["Burn rate (L/hr)", "number"],
  advancement_m: ["Advancement (m)", "number"],
  as_per_qty: ["As-per quantity", "number"],
  true_qty: ["True quantity", "number"],
  fuel_rate: ["Fuel rate", "number"],
  start_time: ["Start", "datetime"],
  stop_time: ["Stop", "datetime"],
  transaction_date: ["Recorded at", "datetime"],
  submitted_at: ["Submitted at", "datetime"],
  closed_at: ["Closed at", "datetime"],
  shift_date: ["Shift date", "date"],
  report_date: ["Report date", "date"],
  production_date: ["Production date", "date"],
  shift_name: ["Shift", "shiftname"],
  status: ["Status", "status"],
  vessel_id: ["Vessel", "vessel"],
  from_vessel_id: ["From vessel", "vessel"],
  to_vessel_id: ["To vessel", "vessel"],
  source_vessel_id: ["Supplied by vessel", "vessel"],
  shift_id: ["Shift", "shift"],
  from_shift_id: ["Sending shift", "shift"],
  to_shift_id: ["Receiving shift", "shift"],
  source_shift_id: ["Changed shift", "shift"],
  site_id: ["Site", "site"],
  project_id: ["Project", "project"],
  equipment_id: ["Equipment", "equipment"],
  submitted_by_user_id: ["Submitted by", "user"],
  transaction_type: ["Entry type", "txtype"],
  adjustment_direction: ["Direction", "direction"],
  fuel_source: ["Fuel source", "text"],
  remarks: ["Remarks", "text"],
  notes: ["Notes", "text"],
  manager_remark: ["Manager remark", "text"],
  admin_remark: ["Admin remark", "text"],
  receiving_vessel: ["Issued to", "text"],
  engine_type: ["Engine type", "text"],
  equipment_type: ["Equipment type", "text"],
  active: ["Still running", "bool"],
  is_active: ["Active", "bool"],
  name: ["Name", "text"],
  code: ["Code", "text"],
  site_code: ["Site code", "text"],
  description: ["Description", "text"],
  vessel_type: ["Vessel type", "text"],
  role: ["Role", "role"],
  username: ["Username", "text"],
  full_name: ["Full name", "text"],
  project_ids: ["Projects", "projects"],
  iot_vessel_id: ["IoT vessel id", "text"],
  iot_engine_name: ["IoT engine name", "text"],
  close_source: ["Closed by", "closesource"],
  waived_requirements: ["Waived requirements", "list"],
  original_filename: ["File", "text"],
  file_size: ["File size", "bytes"],
  content_type: ["File type", "text"],
  attachment_type: ["Document type", "text"],
};

// Internal bookkeeping that means nothing to a reader; still visible in
// "Technical details".
const AUDIT_HIDDEN_FIELDS = new Set([
  "stored_filename", "storage_path", "fuel_transaction", "downstream_reconciled",
  "reversal_transaction_ids", "effective_transaction_id", "transaction_id",
  "reference_id", "reference_type", "ledger_transaction_created", "attachment_id",
  "transfer_id", "fuel_ledger_entries", "fuel_ledger_entries_added", "affects_balance",
  "password_reset", "active_sessions_revoked", "downstream_reconciled_count",
]);

const TX_TYPE_LABELS = {
  RECEIPT: "Fuel receipt",
  TRANSFER_IN: "Transfer in",
  TRANSFER_OUT: "Transfer out",
  ISSUE_OUT: "Fuel issued",
  ENGINE_CONSUMPTION: "Engine fuel use",
  ADJUSTMENT: "Adjustment",
};

function humanizeKey(key) {
  const text = String(key || "").replace(/_id$/, "").replace(/_/g, " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function auditFieldLabel(key) {
  return AUDIT_FIELDS[key]?.[0] || humanizeKey(key);
}

function auditL(value) {
  return value == null || value === "" ? "—" : `${litres(value)} L`;
}

function auditNumber(value) {
  const n = Number(value);
  if (value == null || value === "" || !Number.isFinite(n)) return value == null || value === "" ? "—" : String(value);
  return n.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

// Returns escaped HTML for one stored value.
function auditFormatValue(key, value, entry) {
  if (value === null || value === undefined || value === "") return '<span class="muted">—</span>';
  const kind = AUDIT_FIELDS[key]?.[1] || "text";
  const ref = (prefix) => entry?.refs?.[`${prefix}:${value}`];
  switch (kind) {
    case "litres": return esc(auditL(value));
    case "hours": return esc(`${auditNumber(value)} h`);
    case "number": return esc(auditNumber(value));
    case "datetime": return esc(formatDateTime(value));
    case "date": return esc(formatDateOnly(value));
    case "shiftname": return esc(shiftNameLabel ? shiftNameLabel(value) : value);
    case "status": return statusPill ? statusPill(value) : esc(value);
    case "vessel": return esc(ref("vessel") || vesselNameById(value));
    case "shift": return esc(ref("shift") || `Shift #${value}`);
    case "site": return esc(ref("site") || `Site #${value}`);
    case "project": return esc(ref("project") || `Project #${value}`);
    case "equipment": return esc(ref("equipment") || `Equipment #${value}`);
    case "user": return esc(ref("user") || userDisplayName(value));
    case "txtype": return esc(TX_TYPE_LABELS[value] || humanizeKey(value));
    case "direction": return esc(value === "IN" ? "Added fuel" : value === "OUT" ? "Removed fuel" : value);
    case "bool": return value ? "Yes" : "No";
    case "role": return esc(ROLE_LABELS?.[value] || value);
    case "closesource": return esc(value === "MANUAL" ? "User" : humanizeKey(value));
    case "bytes": return esc(`${auditNumber(Number(value) / 1024)} KB`);
    case "projects":
    case "list":
      if (Array.isArray(value)) return value.length ? esc(value.join(", ")) : '<span class="muted">None</span>';
      return esc(String(value));
    default:
      if (typeof value === "object") return esc(JSON.stringify(value));
      return esc(String(value));
  }
}

function auditSameValue(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a == b;
  const na = Number(a);
  const nb = Number(b);
  if (typeof a !== "object" && typeof b !== "object" && String(a).trim() !== "" && String(b).trim() !== "" && Number.isFinite(na) && Number.isFinite(nb)) {
    return Math.abs(na - nb) < 0.0005;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

function auditVisibleKey(key, value) {
  if (AUDIT_HIDDEN_FIELDS.has(key)) return false;
  if (AUDIT_FIELDS[key]) return true;
  return value === null || typeof value !== "object";
}

// "Field | Before | After" for updates (changed fields only); a simple
// field list for records that were created or removed.
function auditChangesHtml(entry) {
  const oldV = entry.old_values && typeof entry.old_values === "object" ? entry.old_values : null;
  const newV = entry.new_values && typeof entry.new_values === "object" ? entry.new_values : null;

  if (oldV && newV) {
    const keys = [...new Set([...Object.keys(oldV), ...Object.keys(newV)])];
    const rows = keys
      .filter((key) => auditVisibleKey(key, newV[key] ?? oldV[key]))
      .filter((key) => key in oldV && key in newV && !auditSameValue(oldV[key], newV[key]))
      .map((key) => `<tr><td>${esc(auditFieldLabel(key))}</td><td>${auditFormatValue(key, oldV[key], entry)}</td><td>${auditFormatValue(key, newV[key], entry)}</td></tr>`);
    if (!rows.length) return "";
    return `<div class="audit-changes table-wrap"><table class="diff-table"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  }

  const values = newV || oldV;
  if (!values) return "";
  const rows = Object.keys(values)
    .filter((key) => auditVisibleKey(key, values[key]))
    .filter((key) => values[key] !== null && values[key] !== "" && !(Array.isArray(values[key]) && !values[key].length))
    .map((key) => `<tr><td>${esc(auditFieldLabel(key))}</td><td>${auditFormatValue(key, values[key], entry)}</td></tr>`);
  if (!rows.length) return "";
  const heading = newV ? "Recorded values" : "Values before removal";
  return `<details class="audit-raw"><summary>${heading}</summary><div class="audit-changes table-wrap"><table class="diff-table"><tbody>${rows.join("")}</tbody></table></div></details>`;
}

// One sentence describing what happened, written for non-technical readers.
// Returns escaped HTML (without the actor's name, which is added in front).
function auditSentence(entry) {
  const n = entry.new_values || {};
  const o = entry.old_values || {};
  const ctx = entry.context || {};
  const b = (text) => `<b>${esc(text)}</b>`;
  const equipment = ctx.equipment_name || "an engine";
  const target = ctx.target_user_name || n.full_name || n.username || o.full_name || o.username || "a user";
  const named = (values, fallback) => values.name || values.code || fallback;
  const changedTo = (key) => (o[key] !== undefined && !auditSameValue(o[key], n[key]) ? ` from ${b(auditL(o[key]))} to ${b(auditL(n[key]))}` : "");

  switch (entry.action) {
    // Shifts
    case "CREATE_SHIFT":
      return `opened a new shift with ${b(auditL(n.opening_fuel))} opening fuel`;
    case "CLOSE_SHIFT": {
      const waived = Array.isArray(n.waived_requirements) && n.waived_requirements.length ? `, waiving: ${esc(n.waived_requirements.join(", ").toLowerCase().replace(/_/g, " "))}` : "";
      const how = n.close_source && n.close_source !== "MANUAL" ? ` (${esc(humanizeKey(n.close_source).toLowerCase())})` : "";
      return `closed the shift with ${b(auditL(n.calculated_closing_fuel))} remaining${how}${waived}`;
    }
    case "REOPEN_SHIFT":
      return "reopened a closed shift so it could be corrected";
    case "UPDATE_SHIFT_PRODUCTION_DATA":
      return "updated the shift's dredging hours and advancement";

    // Fuel
    case "ESTABLISH_INITIAL_OPENING_FUEL":
      return `set the vessel's starting fuel to ${b(auditL(n.opening_fuel))}`;
    case "CORRECT_OPENING_FUEL":
    case "CORRECT_SHIFT_OPENING_FUEL": {
      const later = Array.isArray(n.downstream_reconciled) ? n.downstream_reconciled.length : 0;
      return `corrected the opening fuel from ${b(auditL(o.opening_fuel))} to ${b(auditL(n.opening_fuel))}${later ? `; ${later} later shift${later === 1 ? " was" : "s were"} recalculated` : ""}`;
    }
    case "CREATE_FUEL_TRANSACTION": {
      const qty = b(auditL(n.quantity));
      switch (n.transaction_type) {
        case "RECEIPT": return `recorded a fuel receipt of ${qty}${n.fuel_source ? ` from ${esc(n.fuel_source)}` : ""}`;
        case "TRANSFER_IN": return `recorded ${qty} received by transfer`;
        case "TRANSFER_OUT": return `recorded ${qty} sent out by transfer`;
        case "ISSUE_OUT": return `recorded ${qty} of fuel issued out`;
        case "ENGINE_CONSUMPTION": return `recorded ${qty} of engine fuel use`;
        case "ADJUSTMENT": return `recorded a fuel adjustment of ${qty} (${n.adjustment_direction === "OUT" ? "removed" : "added"})`;
        default: return `added a fuel ledger entry of ${qty}`;
      }
    }
    case "CORRECT_FUEL_RECEIPT":
      return `corrected a fuel receipt${changedTo("quantity") || ""}`;
    case "CORRECT_ADJUSTMENT":
      return `corrected a fuel adjustment from ${b(`${auditL(o.quantity)} ${o.adjustment_direction === "OUT" ? "removed" : "added"}`)} to ${b(`${auditL(n.quantity)} ${n.adjustment_direction === "OUT" ? "removed" : "added"}`)}`;

    // Engine
    case "CREATE_ENGINE_EVENT":
      return n.active
        ? `started ${b(equipment)}`
        : `logged ${b(equipment)} running ${b(`${auditNumber(n.hours_run)} h`)}, using ${b(auditL(n.consumption))}`;
    case "UPDATE_ENGINE_EVENT": {
      const fuel = o.consumption !== undefined && !auditSameValue(o.consumption, n.consumption) ? `: fuel used ${b(auditL(o.consumption))} → ${b(auditL(n.consumption))}` : "";
      return `corrected the ${b(equipment)} engine log${fuel}`;
    }
    case "DELETE_ENGINE_EVENT":
      return `deleted the ${b(equipment)} engine log (${esc(auditNumber(o.hours_run))} h, ${esc(auditL(o.consumption))})`;

    // Transfers
    case "INITIATE_TRANSFER":
      return `started a transfer of ${b(auditL(n.initiated_quantity))} from ${b(ctx.from_vessel_name || "—")} to ${b(ctx.to_vessel_name || "—")}`;
    case "CONFIRM_TRANSFER_RECEIVING":
      return `confirmed receiving ${b(auditL(n.received_quantity))}${Number(n.loss_quantity) ? ` (${esc(auditL(n.loss_quantity))} lost in transfer)` : ""}`;
    case "SUBMIT_TRANSFER_FOR_REVIEW":
      return "sent the transfer for manager review";
    case "APPROVE_TRANSFER":
      return `approved the transfer: ${b(ctx.from_vessel_name || "sender")} −${esc(auditL(n.initiated_quantity))}, ${b(ctx.to_vessel_name || "receiver")} +${esc(auditL(n.received_quantity))}`;
    case "REJECT_TRANSFER":
      return "rejected the transfer; no fuel balances were changed";
    case "CORRECT_TRANSFER":
    case "CORRECT_APPROVED_TRANSFER":
      return "corrected the transfer quantities";
    case "VOID_TRANSFER":
      return `voided the transfer${o.initiated_quantity ? ` of ${b(auditL(o.initiated_quantity))}` : ""} and reversed its effect on ${b(ctx.from_vessel_name || "the sender")} and ${b(ctx.to_vessel_name || "the receiver")}`;
    case "RECORD_BALANCE_NEUTRAL_TRANSFER_LEDGER":
      return "added report-only ledger entries for the transfer (fuel balances were not changed)";
    case "ADD_TRANSFER_ATTACHMENT":
      return "attached a document to the transfer";

    // Fuel issues
    case "CREATE_FUEL_ISSUE":
      return `reported ${b(auditL(n.quantity))} of fuel issued to ${b(n.receiving_vessel || "—")}, pending approval`;
    case "APPROVE_FUEL_ISSUE":
      return `approved a fuel issue${n.downstream_reconciled ? "; later shifts were recalculated" : ""}`;

    // Soundings, production, files
    case "CREATE_SOUNDING": return "submitted a tank sounding";
    case "UPDATE_SOUNDING": return "replaced the sounding document";
    case "DELETE_SOUNDING": return "deleted a tank sounding";
    case "CREATE_PRODUCTION_RECORD": return `added a production record (true quantity ${b(auditNumber(n.true_qty))})`;
    case "UPDATE_PRODUCTION_RECORD": return "corrected a production record";
    case "DELETE_PRODUCTION_RECORD": return "deleted a production record";
    case "UPLOAD_ATTACHMENT": return `uploaded the file ${b(n.original_filename || "—")}`;
    case "DELETE_ATTACHMENT": return `deleted the file ${b(o.original_filename || "—")}`;
    case "REMOVE_SHIFT_ATTACHMENT_LINK": return `removed a ${esc(String(o.attachment_type || "document").toLowerCase().replace(/_/g, " "))} from the shift (the file itself was kept)`;

    // Setup / masters
    case "CREATE_PROJECT": return `created the project ${b(named(n, "—"))}`;
    case "UPDATE_PROJECT": return `updated the project ${b(named(n, ctx.project_name || "—"))}`;
    case "CREATE_SITE": return `created the site ${b(named(n, "—"))}`;
    case "UPDATE_SITE": return `updated the site ${b(named(n, ctx.site_name || "—"))}`;
    case "CREATE_VESSEL": return `added the vessel ${b(named(n, "—"))}`;
    case "UPDATE_VESSEL": return `updated the vessel ${b(named(n, ctx.vessel_name || "—"))}`;
    case "MOVE_VESSEL_SITE": return `moved ${b(ctx.vessel_name || "the vessel")} to the site ${b(entry.refs?.[`site:${n.site_id}`] || "—")}`;
    case "MOVE_VESSEL_PROJECT": return `moved ${b(ctx.vessel_name || "the vessel")} to the project ${b(entry.refs?.[`project:${n.project_id}`] || "—")}`;
    case "UPDATE_VESSEL_FUEL_THRESHOLD": return `changed the low-fuel alert level${changedTo("fuel_threshold_litres") || ` to ${b(auditL(n.fuel_threshold_litres))}`}`;
    case "CREATE_EQUIPMENT": return `added the equipment ${b(named(n, "—"))}`;
    case "UPDATE_EQUIPMENT": return `updated the equipment ${b(named(n, ctx.equipment_name || "—"))}`;
    case "CREATE_VESSEL_TYPE": return `added the vessel type ${b(named(n, "—"))}`;
    case "UPDATE_VESSEL_TYPE": return `updated the vessel type ${b(named(n, "—"))}`;

    // Users
    case "CREATE_USER": return `created the account ${b(target)} (${esc(ROLE_LABELS?.[n.role] || n.role || "")})`;
    case "UPDATE_USER": return `updated the account ${b(target)}`;
    case "RESET_USER_PASSWORD": return `reset the password for ${b(target)} and signed them out everywhere`;

    // IoT
    case "INGEST_IOT_PAYLOAD": return "created and filled a shift from IoT vendor data";
    case "SET_VESSEL_IOT_MAPPING": return `linked ${b(ctx.vessel_name || "the vessel")} to IoT vessel id ${b(n.iot_vessel_id || "—")}`;
    case "SET_EQUIPMENT_IOT_MAPPING": return `linked ${b(ctx.equipment_name || "equipment")} to IoT engine ${b(n.iot_engine_name || "—")}`;

    // System
    case "BOOTSTRAP_ADMIN": return `created the first administrator account ${b(target)} during installation`;
    case "BOOTSTRAP_PROJECT": return `created the project ${b(named(n, "—"))} during installation`;
    case "BOOTSTRAP_VESSEL": return `created the vessel ${b(named(n, "—"))} during installation`;
    case "BOOTSTRAP_EQUIPMENT": return `created the equipment ${b(named(n, "—"))} during installation`;

    default:
      return esc(humanizeKey(entry.action).toLowerCase());
  }
}

function auditContextHtml(entry) {
  const ctx = entry.context || {};
  const parts = [];
  if (ctx.transfer_label) {
    parts.push(esc(ctx.transfer_label));
  } else if (ctx.shift_label) {
    parts.push(esc(ctx.shift_label));
  } else if (ctx.vessel_name) {
    parts.push(esc(ctx.vessel_name));
  }
  return parts.join(" · ");
}

function auditActorName(entry) {
  if (entry.user_name) return entry.user_name;
  if (entry.user_id == null) return "System";
  return userDisplayName(entry.user_id);
}

function auditHeadline(entry) {
  const actor = `<b>${esc(auditActorName(entry))}</b>`;
  if (entry.action === "RECONCILE_DOWNSTREAM_SHIFT_FUEL") {
    const source = entry.refs?.[`shift:${entry.new_values?.source_shift_id}`];
    return `Fuel balance recalculated automatically after a change by ${actor}${source ? ` on <b>${esc(source)}</b>` : " on an earlier shift"}`;
  }
  return `${actor} ${auditSentence(entry)}`;
}

function auditEntryHtml(entry, { showDate = false } = {}) {
  const meta = AUDIT_CATEGORY_META[entry.category] || AUDIT_CATEGORY_META.other;
  const when = new Date(entry.created_at);
  const time = Number.isNaN(when.getTime())
    ? esc(entry.created_at || "")
    : esc(showDate
      ? when.toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
      : when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }));
  const context = auditContextHtml(entry);
  const correction = AUDIT_CORRECTIONS.has(entry.action)
    ? '<span class="cat-badge tone-red">Correction</span>'
    : entry.action === "RECONCILE_DOWNSTREAM_SHIFT_FUEL"
      ? '<span class="cat-badge">Automatic</span>'
      : "";
  const changes = auditChangesHtml(entry);
  const technical = `
    <details class="audit-raw">
      <summary>Technical details</summary>
      <div class="muted mt8">Record #${entry.id} · ${esc(entry.action)} · ${esc(entry.entity)}${entry.entity_id == null ? "" : ` #${entry.entity_id}`}${entry.details ? ` · ${esc(entry.details)}` : ""}</div>
      <div class="audit-raw-grid">
        <div><strong class="muted">Before</strong><pre>${entry.old_values ? esc(JSON.stringify(entry.old_values, null, 2)) : "—"}</pre></div>
        <div><strong class="muted">After</strong><pre>${entry.new_values ? esc(JSON.stringify(entry.new_values, null, 2)) : "—"}</pre></div>
      </div>
    </details>`;

  return `
    <div class="audit-entry">
      <div class="audit-time">${time}</div>
      <div>
        <div class="audit-headline">
          <span class="cat-badge ${meta.tone ? `tone-${meta.tone}` : ""}">${esc(meta.label)}</span>
          ${correction}
          <span class="audit-sentence">${auditHeadline(entry)}</span>
        </div>
        ${context ? `<div class="audit-context">${context}</div>` : ""}
        ${entry.reason ? `<div class="audit-reason"><b>Reason:</b> ${esc(entry.reason)}</div>` : ""}
        ${changes}
        ${technical}
      </div>
    </div>`;
}

function auditDayLabel(date) {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

// Timeline grouped by day. Used by the Audit log page and the per-shift
// history in Shift management.
function renderAuditFeed(containerId, rows, emptyText = "No activity recorded.") {
  const el = $(containerId);
  if (!el) return;
  if (!rows.length) {
    el.innerHTML = `<div class="empty-state muted">${esc(emptyText)}</div>`;
    return;
  }
  const groups = [];
  for (const entry of rows) {
    const date = new Date(entry.created_at);
    const key = Number.isNaN(date.getTime()) ? "Unknown date" : auditDayLabel(date);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(entry);
    else groups.push({ key, rows: [entry] });
  }
  el.innerHTML = groups
    .map((group) => `<div class="audit-day">${esc(group.key)}</div><div class="audit-feed">${group.rows.map((entry) => auditEntryHtml(entry)).join("")}</div>`)
    .join("");
}

async function loadAuditFilterOptions() {
  if (auditUsersLoaded) return;
  try {
    const users = await api("/api/users");
    const userSelect = $("auditUser");
    if (userSelect) {
      userSelect.innerHTML = `<option value="">Everyone</option>${users
        .map((user) => `<option value="${user.id}">${esc(user.full_name || user.username)}</option>`)
        .join("")}`;
    }
    const vesselSelect = $("auditVessel");
    if (vesselSelect) {
      vesselSelect.innerHTML = `<option value="">All vessels</option>${vessels
        .map((vessel) => `<option value="${vessel.id}">${esc(vessel.name)}</option>`)
        .join("")}`;
    }
    auditUsersLoaded = true;
  } catch (e) {
    console.warn("Could not load audit filter options:", e);
  }
}

async function loadAudit(reset = false) {
  try {
    if (!isAdmin()) {
      throw new Error("Only an administrator can view the audit log.");
    }
    if (reset) auditOffset = 0;
    await loadAuditFilterOptions();

    const params = new URLSearchParams({ limit: AUDIT_PAGE_SIZE, offset: auditOffset });
    const filters = {
      category: $("auditCategory")?.value,
      user_id: $("auditUser")?.value,
      vessel_id: $("auditVessel")?.value,
      from_date: $("auditFrom")?.value,
      to_date: $("auditTo")?.value,
      search: $("auditSearch")?.value.trim(),
    };
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }

    $("auditStatus").textContent = "Loading…";
    const rows = await api(`/api/audit?${params.toString()}`);
    renderAuditFeed("auditList", rows, "No activity matches these filters.");
    $("auditStatus").textContent = rows.length
      ? `Showing ${auditOffset + 1}–${auditOffset + rows.length}, newest first.`
      : "";
    renderAuditPagination(rows.length);
  } catch (e) {
    $("auditStatus").textContent = "";
    $("auditList").innerHTML = "";
    message(e.message, "error");
  }
}

function renderAuditPagination(rowCount) {
  const el = $("auditPagination");
  if (!el) return;
  const page = Math.floor(auditOffset / AUDIT_PAGE_SIZE) + 1;
  const hasPrevious = auditOffset > 0;
  const hasNext = rowCount === AUDIT_PAGE_SIZE;
  el.innerHTML = hasPrevious || hasNext
    ? `<button class="btn btn-sm" onclick="previousAuditPage()" ${hasPrevious ? "" : "disabled"}>Newer</button>
       <span class="muted">Page ${page}</span>
       <button class="btn btn-sm" onclick="nextAuditPage()" ${hasNext ? "" : "disabled"}>Older</button>`
    : "";
}

async function nextAuditPage() {
  auditOffset += AUDIT_PAGE_SIZE;
  await loadAudit();
}

async function previousAuditPage() {
  auditOffset = Math.max(0, auditOffset - AUDIT_PAGE_SIZE);
  await loadAudit();
}

function clearAuditFilters() {
  for (const id of ["auditCategory", "auditUser", "auditVessel", "auditFrom", "auditTo", "auditSearch"]) {
    if ($(id)) $(id).value = "";
  }
  loadAudit(true);
}


// ============================================================
// USERS
// ============================================================

async function loadUsers() {
  try {
    const rows = await api("/api/users");

    // Store users for inline editing/status changes.
    currentUsers = rows;

    table(
      "usersList",
      ["ID", "Username", "Name", "Role", "Projects", "Status", "Actions"],
      rows.map((x) => [
        x.id,

        esc(x.username),

        esc(x.full_name),

        esc(x.role),

        x.role === "ADMIN"
          ? "All projects"
          : esc((x.project_ids || [])
              .map((id) => projects.find((project) => Number(project.id) === Number(id))?.name)
              .filter(Boolean)
              .join(", ") || "None assigned"),

        `<button
          class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
          onclick="toggleUserActive(${x.id}, ${x.is_active})"
        >
          ${x.is_active ? "Active" : "Inactive"}
        </button>`,

        `
          <button
            class="btn btn-sm btn-warn"
            onclick="editUser(${x.id})"
          >
            Edit
          </button>

          <button
            class="btn btn-sm"
            onclick="resetUserPassword(${x.id})"
          >
            Reset Password
          </button>
        `,
      ]),
    );

    const backups = await api("/api/backup");

    table(
      "backupsList",
      ["Filename", "Created", ""],
      backups.map((x) => {
        const filename = x.filename || x;
        return [
          esc(filename),
          esc(x.created_at || ""),
          `<button class="btn btn-sm" type="button" data-filename="${esc(filename)}" onclick="downloadBackup(this.dataset.filename)">Download</button>`,
        ];
      }),
    );

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// ADD USER
// ============================================================

function addUser() {
  const tableEl = document.querySelector("#usersList table");

  if (!tableEl) {
    message("Users table not found.", "error");
    return;
  }

  const tbody = tableEl.querySelector("tbody");

  if (!tbody) {
    message("Users table body not found.", "error");
    return;
  }

  if (tbody.querySelector(".new-user-row")) {
    return;
  }

  const row = document.createElement("tr");

  row.className = "new-user-row";

  row.innerHTML = `
    <td>New</td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="newUserUsername"
        placeholder="Username"
      >
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="newUserFullName"
        placeholder="Full name"
      >
    </td>

    <td>
      <select
        class="master-inline-input"
        id="newUserRole"
      >
        <option value="OPERATOR">OPERATOR</option>
        <option value="MANAGER">MANAGER</option>
        <option value="ADMIN">ADMIN</option>
      </select>
    </td>

    <td>
      <select class="master-inline-input" id="newUserProjects" multiple size="3">
        ${projects.map((project) => '<option value="' + project.id + '">' + esc(project.name) + '</option>').join("")}
      </select>
      <small>Ctrl-click to select multiple projects</small>
    </td>

    <td>
      <select
        class="master-inline-input"
        id="newUserStatus"
      >
        <option value="true">Active</option>
        <option value="false">Inactive</option>
      </select>
    </td>

    <td>
      <input
        type="password"
        class="master-inline-input"
        id="newUserPassword"
        placeholder="Initial password"
      >

      <div class="mt8">
        <button
          class="btn btn-sm btn-success"
          onclick="saveNewUser()"
        >
          Save
        </button>

        <button
          class="btn btn-sm"
          onclick="cancelNewUser()"
        >
          Cancel
        </button>
      </div>
    </td>
  `;

  tbody.prepend(row);

  document
    .querySelector("#newUserUsername")
    ?.focus();
}


function cancelNewUser() {
  loadUsers();
}


async function saveNewUser() {
  try {
    const username = document
      .querySelector("#newUserUsername")
      ?.value.trim();

    const fullName = document
      .querySelector("#newUserFullName")
      ?.value.trim();

    const role = document
      .querySelector("#newUserRole")
      ?.value;

    const password = document
      .querySelector("#newUserPassword")
      ?.value;

    const projectIds = Array.from(
      document.querySelector("#newUserProjects")?.selectedOptions || [],
    ).map((option) => Number(option.value));

    const isActive =
      document
        .querySelector("#newUserStatus")
        ?.value === "true";

    if (!username) {
      throw Error("Username is required.");
    }

    if (!fullName) {
      throw Error("Full name is required.");
    }

    if (!["ADMIN", "MANAGER", "OPERATOR"].includes(role)) {
      throw Error("Invalid user role.");
    }

    if (!password) {
      throw Error("Initial password is required.");
    }

    const confirmed = await uiConfirm(
      `Create user "${username}" as ${role}?`
    );

    if (!confirmed) {
      return;
    }

    await api("/api/users", {
      method: "POST",
      body: JSON.stringify({
        username: username,
        password: password,
        role: role,
        full_name: fullName,
        project_ids: role === "ADMIN" ? [] : projectIds,
      }),
    });

    message(
      `User "${username}" created successfully.`,
      "success"
    );

    await loadUsers();

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// EDIT USER - INLINE
// ============================================================

async function editUser(id) {
  try {
    const user = await api(`/api/users/${id}`);

    const tableEl = document.querySelector("#usersList table");

    if (!tableEl) {
      message("Users table not found.", "error");
      return;
    }

    const rows = Array.from(
      tableEl.querySelectorAll("tbody tr")
    );

    const row = rows.find(
      (r) =>
        r.children[0] &&
        r.children[0].textContent.trim() === String(id)
    );

    if (!row) {
      message("User row not found.", "error");
      return;
    }

    row.innerHTML = `
      <td>
        ${user.id}
      </td>

      <td>
        <input
          type="text"
          class="master-inline-input"
          id="editUserUsername_${id}"
          value="${esc(user.username || "")}"
        >
      </td>

      <td>
        <input
          type="text"
          class="master-inline-input"
          id="editUserFullName_${id}"
          value="${esc(user.full_name || "")}"
        >
      </td>

      <td>
        <select
          class="master-inline-input"
          id="editUserRole_${id}"
        >
          <option
            value="OPERATOR"
            ${user.role === "OPERATOR" ? "selected" : ""}
          >
            OPERATOR
          </option>

          <option
            value="MANAGER"
            ${user.role === "MANAGER" ? "selected" : ""}
          >
            MANAGER
          </option>

          <option
            value="ADMIN"
            ${user.role === "ADMIN" ? "selected" : ""}
          >
            ADMIN
          </option>
        </select>
      </td>

      <td>
        <select class="master-inline-input" id="editUserProjects_${id}" multiple size="3">
          ${projects.map((project) => '<option value="' + project.id + '"' + ((user.project_ids || []).map(Number).includes(Number(project.id)) ? " selected" : "") + '>' + esc(project.name) + '</option>').join("")}
        </select>
        <small>${user.role === "ADMIN" ? "Admins can access all projects." : "Ctrl-click to select multiple projects"}</small>
      </td>

      <td>
        <select
          class="master-inline-input"
          id="editUserStatus_${id}"
        >
          <option
            value="true"
            ${user.is_active ? "selected" : ""}
          >
            Active
          </option>

          <option
            value="false"
            ${!user.is_active ? "selected" : ""}
          >
            Inactive
          </option>
        </select>
      </td>

      <td>
        <button
          class="btn btn-sm btn-success"
          onclick="saveUser(${id})"
        >
          Save
        </button>

        <button
          class="btn btn-sm"
          onclick="loadUsers()"
        >
          Cancel
        </button>
      </td>
    `;

    document
      .querySelector(`#editUserUsername_${id}`)
      ?.focus();

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// SAVE USER EDIT
// ============================================================

async function saveUser(id) {
  try {
    const username = document
      .querySelector(`#editUserUsername_${id}`)
      ?.value.trim();

    const fullName = document
      .querySelector(`#editUserFullName_${id}`)
      ?.value.trim();

    const role = document
      .querySelector(`#editUserRole_${id}`)
      ?.value;

    const isActive =
      document
        .querySelector(`#editUserStatus_${id}`)
        ?.value === "true";

    const projectIds = Array.from(
      document.querySelector("#editUserProjects_" + id)?.selectedOptions || [],
    ).map((option) => Number(option.value));

    if (!username) {
      throw Error("Username is required.");
    }

    if (!fullName) {
      throw Error("Full name is required.");
    }

    if (!["ADMIN", "MANAGER", "OPERATOR"].includes(role)) {
      throw Error("Invalid user role.");
    }

    if (
      me &&
      Number(id) === Number(me.id) &&
      !isActive
    ) {
      throw Error("You cannot deactivate your own account.");
    }

    const confirmed = await uiConfirm(
      `Save changes to user "${username}"?`
    );

    if (!confirmed) {
      return;
    }

    await api(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        username: username,
        role: role,
        full_name: fullName,
        is_active: isActive,
        project_ids: role === "ADMIN" ? [] : projectIds,
      }),
    });

    message(
      `User "${username}" updated successfully.`,
      "success"
    );

    await loadUsers();

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// STATUS TOGGLE
// ============================================================

async function toggleUserActive(id, currentlyActive) {
  try {
    const user = await api(`/api/users/${id}`);

    const newStatus = !currentlyActive;

    if (
      me &&
      Number(id) === Number(me.id) &&
      !newStatus
    ) {
      throw Error("You cannot deactivate your own account.");
    }

    const confirmed = await uiConfirm(
      `${newStatus ? "Activate" : "Deactivate"} user "${user.username}"?`
    );

    if (!confirmed) {
      return;
    }

    await api(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        username: user.username,
        role: user.role,
        full_name: user.full_name,
        is_active: newStatus,
      }),
    });

    message(
      `User "${user.username}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success"
    );

    await loadUsers();

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// RESET PASSWORD
// ============================================================

async function resetUserPassword(id) {
  try {
    const user = await api(`/api/users/${id}`);

    const newPassword = await uiPrompt(
      `Enter new password for "${user.username}":`
    );

    if (newPassword === null) {
      return;
    }

    if (!newPassword) {
      throw Error("New password is required.");
    }

    const confirmed = await uiConfirm(
      `Reset password for "${user.username}"?`
    );

    if (!confirmed) {
      return;
    }

    await api(`/api/users/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify({
        new_password: newPassword,
      }),
    });

    message(
      `Password for "${user.username}" was reset successfully.`,
      "success"
    );

  } catch (e) {
    message(e.message, "error");
  }
}
async function createBackup() {
  try {
    const r = await api("/api/backup", { method: "POST" });
    message(r.message, "success");
    await loadUsers();
  } catch (e) {
    message(e.message, "error");
  }
}
[
  "saveAdminEngineEvent",
  "deleteAdminEngineEvent",
  "reopenAdminShift",
  "saveAdminShiftOperationalData",
  "correctAdminOpeningFuel",
  "closeAdminShift",
  "saveAdminProduction",
  "deleteAdminProduction",
  "correctAdminReceipt",
  "correctAdminAdjustment",
  "correctAdminTransfer",
  "createAdminSounding",
  "correctAdminSounding",
  "deleteAdminSounding",
  "removeAdminShiftAttachment",
].forEach((name) => {
  const original = window[name];
  if (typeof original !== "function") return;
  window[name] = (...args) =>
    runAdminAction(`${name}:${args[0] ?? "selected"}`, () => original(...args));
});

let selectedIotPayload = null;
let iotPayloadOffset = 0;
const IOT_PAYLOAD_PAGE_SIZE = 100;

async function loadIotPayloads() {
  const status = $("iotStatusFilter")?.value || "";
  await api("/api/iot/payloads/process-ready", { method: "POST" });
  const rows = await api(`/api/iot/payloads?limit=${IOT_PAYLOAD_PAGE_SIZE}&offset=${iotPayloadOffset}${status ? `&status=${encodeURIComponent(status)}` : ""}`);
  $("iotPayloadList").innerHTML = `<table><thead><tr><th>ID</th><th>Received</th><th>External vessel</th><th>Window</th><th>Status</th><th>Issues</th><th></th></tr></thead><tbody>${rows.length ? rows.map((row) => `<tr>
    <td>${row.id}</td><td>${esc(formatDateTime(row.received_at))}</td><td>${esc(row.external_vessel_id || "—")}</td>
    <td>${esc(row.window_start ? `${formatDateTime(row.window_start)} – ${formatDateTime(row.window_end)}` : "—")}</td>
    <td>${esc(row.status)}</td><td>${esc((row.errors || []).join("; ") || (row.warnings || []).join("; ") || "—")}</td>
    <td><button class="btn btn-ghost" onclick="openIotPayload(${row.id})">Inspect</button></td></tr>`).join("") : `<tr><td colspan="7" class="muted">No payloads found.</td></tr>`}</tbody></table>`;
  $("iotPayloadPagination").innerHTML = `${iotPayloadOffset ? '<button class="btn btn-ghost" onclick="changeIotPayloadPage(-1)">Previous</button>' : ""}<span class="muted">Showing ${rows.length ? iotPayloadOffset + 1 : 0}–${iotPayloadOffset + rows.length}</span>${rows.length === IOT_PAYLOAD_PAGE_SIZE ? '<button class="btn btn-ghost" onclick="changeIotPayloadPage(1)">Next</button>' : ""}`;
}

function changeIotPayloadPage(direction) {
  iotPayloadOffset = Math.max(0, iotPayloadOffset + direction * IOT_PAYLOAD_PAGE_SIZE);
  loadIotPayloads().catch((error) => message(error.message, "error"));
}

async function openIotPayload(id) {
  const [payload, options] = await Promise.all([
    api(`/api/iot/payloads/${id}`), api("/api/iot/mapping-options"),
  ]);
  selectedIotPayload = payload;
  const names = [...new Set([
    ...(payload.raw_payload?.engineRunDetails || []).map((x) => x?.engine),
    ...(payload.raw_payload?.fuelStock || []).map((x) => x?.engine),
  ].filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim()))];
  const currentVessel = options.vessels.find((v) => v.iot_vessel_id === payload.external_vessel_id);
  const canMap = ["AWAITING_MAPPING", "REJECTED"].includes(payload.status);
  $("iotPayloadDetail").innerHTML = `<div class="card mt8"><div class="section-head"><span class="dot"></span>Payload #${payload.id} · ${esc(payload.status)}</div>
    <p><strong>Received:</strong> ${esc(formatDateTime(payload.received_at))} · <strong>Internal vessel:</strong> ${esc(payload.vessel_id ?? "Not mapped")}</p>
    ${payload.errors?.length ? `<div class="note note-err">${payload.errors.map(esc).join("<br>")}</div>` : ""}
    ${payload.warnings?.length ? `<div class="note note-warn">${payload.warnings.map(esc).join("<br>")}</div>` : ""}
    ${payload.status === "READY" ? `<div class="flex mt8"><button class="btn btn-primary" onclick="applyReadyIotPayload(${payload.id})">Apply payload</button></div>` : ""}
    ${canMap ? `<div class="grid mt8"><div><label for="iotMapVessel">Map external vessel ${esc(payload.external_vessel_id || "")}</label><select id="iotMapVessel"><option value="">Select vessel</option>${groupedVesselOptions(options.vessels, (v) => `<option value="${v.id}" ${currentVessel?.id === v.id ? "selected" : ""}>${esc(v.name)}${v.iot_vessel_id ? ` · ${esc(v.iot_vessel_id)}` : ""}</option>`)}</select></div></div>
      <div id="iotEngineMappings" class="grid mt8">${names.map((name, i) => `<div><label for="iotEngineMap${i}">Vendor engine: ${esc(name)}</label><select id="iotEngineMap${i}" data-engine="${esc(name)}"><option value="">Select equipment</option></select></div>`).join("")}</div>
      <div class="flex mt8"><button class="btn btn-primary" onclick="saveIotPayloadMapping()">Save mapping and apply</button></div>` : ""}
    <details class="mt8"><summary>Raw JSON</summary><pre class="iot-raw-json">${esc(JSON.stringify(payload.raw_payload, null, 2))}</pre></details>
    ${payload.result ? `<details class="mt8"><summary>Processing result</summary><pre class="iot-raw-json">${esc(JSON.stringify(payload.result, null, 2))}</pre></details>` : ""}
    </div>`;
  if (canMap) {
    const fill = () => {
      const vesselId = Number($("iotMapVessel").value);
      const choices = options.equipment.filter((e) => e.vessel_id === vesselId);
      document.querySelectorAll("#iotEngineMappings select").forEach((sel) => {
        const current = choices.find((e) => e.iot_engine_name?.toLowerCase() === sel.dataset.engine.toLowerCase());
        sel.innerHTML = `<option value="">Select equipment</option>${choices.map((e) => `<option value="${e.id}" ${current?.id === e.id ? "selected" : ""}>${esc(e.name)}${e.iot_engine_name ? ` · ${esc(e.iot_engine_name)}` : ""}</option>`).join("")}`;
      });
    };
    $("iotMapVessel").addEventListener("change", fill);
    fill();
  }
}

async function applyReadyIotPayload(id) {
  try {
    const outcome = await api(`/api/iot/payloads/${id}/reprocess`, { method: "POST" });
    message(outcome.status === "PROCESSED" ? "Payload applied to its reporting-date shift." : `Payload status: ${outcome.status}.`, outcome.status === "PROCESSED" ? "success" : "warn");
    await loadIotPayloads();
    await openIotPayload(id);
  } catch (error) { message(error.message, "error"); }
}

async function saveIotPayloadMapping() {
  try {
    const vesselId = Number($("iotMapVessel").value);
    if (!vesselId) throw Error("Select the internal vessel.");
    const vendorId = String(selectedIotPayload.external_vessel_id || "").trim();
    if (!vendorId) throw Error("This payload has no valid external vessel ID to map.");
    const engineSelects = [...document.querySelectorAll("#iotEngineMappings select")];
    if (engineSelects.some((item) => !item.value)) throw Error("Map each vendor engine name to existing equipment before applying.");
    await api(`/api/iot/vessels/${vesselId}/mapping`, { method: "PUT", body: JSON.stringify({ iot_vessel_id: vendorId }) });
    for (const item of engineSelects) {
      await api(`/api/iot/equipment/${Number(item.value)}/mapping`, { method: "PUT", body: JSON.stringify({ iot_engine_name: item.dataset.engine }) });
    }
    const result = await api(`/api/iot/payloads/${selectedIotPayload.id}`);
    message(result.status === "PROCESSED" ? "Mappings saved and queued payloads were applied in reporting-window order." : `Mappings saved. Payload status: ${result.status}.`, result.status === "PROCESSED" ? "success" : "warn");
    await loadIotPayloads();
    await openIotPayload(selectedIotPayload.id);
  } catch (error) { message(error.message, "error"); }
}

$("iotStatusFilter")?.addEventListener("change", () => {
  iotPayloadOffset = 0;
  loadIotPayloads().catch((error) => message(error.message, "error"));
});

document.querySelectorAll(".tab-btn").forEach((b) =>
  b.addEventListener("click", () => showPage(b.dataset.page)),
);
document.querySelectorAll("[data-transfer-view]").forEach((button) =>
  button.addEventListener("click", () => showTransferView(button.dataset.transferView)),
);
$('issueSourceVessel').addEventListener("change", refreshIssueShift);
$('issueDate').addEventListener("change", refreshIssueShift);
$('issueShift').addEventListener("change", refreshIssueShift);
$('changeOpeningFuelButton').addEventListener('click', changeOpeningFuel);
$("shiftVessel").addEventListener("change", refreshShiftEquipment);
$("shiftVessel").addEventListener("change", () => updateShiftFormForVessel());
$("transferFrom").addEventListener("change", refreshTransferShifts);
$("transferTo").addEventListener("change", refreshTransferShifts);
$("transferDate").addEventListener("change", refreshTransferShifts);
$("transferShift").addEventListener("change", refreshTransferShifts);
$("soundingVessel").addEventListener("change", loadSoundingShift);
$("soundingDate").addEventListener("change", loadSoundingShift);
$("soundingShift").addEventListener("change", loadSoundingShift);
$("productionProject").addEventListener("change", () =>
  vesselSelect(
    "productionVessel",
    vessels.filter(
      (v) => String(v.project_id) === $("productionProject").value,
    ),
  ),
);
window.addEventListener("hashchange", () => {
  if (!me || $("appWrap").classList.contains("hidden")) return;
  const page = pageFromHash();
  if (!page) {
    if (currentPage) setPageHash(currentPage, "replace");
    return;
  }
  if (page !== currentPage) showPage(page, { history: "none" });
});
window.addEventListener("load", async () => {
  if (token())
    try {
      await init();
    } catch (_) {
      showLogin();
    }
});
