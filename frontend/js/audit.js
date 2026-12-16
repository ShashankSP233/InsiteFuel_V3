"use strict";
// Audit log page and the per-shift history timeline.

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
  lubricants: { label: "Lubricant", tone: "green" },
  users: { label: "Users", tone: "yellow" },
  access: { label: "Sign-in", tone: "" },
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
  "REMOVE_TRANSFER_ATTACHMENT",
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
  "declared_content_type", "source",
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
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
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

const LUBRICANT_CHANGE_WORDS = {
  RECEIPT: "a receipt",
  CONSUMPTION: "consumption",
  ADJUSTMENT_IN: "an adjustment up",
  ADJUSTMENT_OUT: "an adjustment down",
  TRANSFER_OUT: "a transfer",
  TRANSFER_IN: "a transfer",
};
const lubQty = (value, unit = "") => `${f(value)}${unit ? ` ${unit}` : ""}`;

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
      if (n.source === "SINGLE_SHIFT") return "recorded the evening shift as not worked (the morning was the only shift of the day)";
      return `opened a new shift with ${b(auditL(n.opening_fuel))} opening fuel${n.single_shift_day ? ", as the only shift of the day" : ""}`;
    case "SET_SINGLE_SHIFT_DAY":
      return n.single_shift_day
        ? "marked the shift as the only shift of the day (no evening shift)"
        : "unmarked the shift as the only shift of the day";
    case "CLOSE_SHIFT": {
      const waived = Array.isArray(n.waived_requirements) && n.waived_requirements.length ? `, waiving: ${esc(n.waived_requirements.join(", ").toLowerCase().replace(/_/g, " "))}` : "";
      if (n.close_source === "AUTO_SINGLE_SHIFT") return "closed the evening shift automatically with no entries (not worked)";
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
    case "REMOVE_TRANSFER_ATTACHMENT":
      return `removed a transfer note${o.original_filename ? ` (${esc(o.original_filename)})` : ""} from the transfer (the file itself was kept)`;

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

    // Lubricants
    case "CREATE_LUBRICANT": return `added the lubricant ${b(named(n, "—"))} (${esc(n.unit || "L")})`;
    case "UPDATE_LUBRICANT": return `updated the lubricant ${b(n.name || o.name || "—")}`;
    case "ADD_VESSEL_LUBRICANT":
      return `started tracking ${b(n.lubricant || "a lubricant")} on ${b(ctx.vessel_name || "the vessel")} with ${b(lubQty(n.opening_quantity, n.unit))} opening stock on ${b(formatDateOnly(n.opening_date))}`;
    case "UPDATE_VESSEL_LUBRICANT":
      return n.is_active
        ? `resumed tracking ${b(n.lubricant || "a lubricant")} on ${b(ctx.vessel_name || "the vessel")}`
        : `stopped tracking ${b(n.lubricant || "a lubricant")} on ${b(ctx.vessel_name || "the vessel")}`;
    case "RECORD_LUBRICANT_CHANGE":
      return `recorded ${esc(LUBRICANT_CHANGE_WORDS[n.transaction_type] || "a change")} of ${b(lubQty(n.quantity, n.unit))} ${b(n.lubricant || "lubricant")} on ${b(ctx.vessel_name || "the vessel")} for ${b(formatDateOnly(n.entry_date))}`;
    case "TRANSFER_LUBRICANT":
      return `transferred ${b(lubQty(n.quantity, n.unit))} ${b(n.lubricant || "lubricant")} from ${b(entry.refs?.[`vessel:${n.from_vessel_id}`] || "a vessel")} to ${b(entry.refs?.[`vessel:${n.to_vessel_id}`] || "a vessel")} on ${b(formatDateOnly(n.entry_date))}`;
    case "VOID_LUBRICANT_CHANGE": {
      const what = o.transaction_type === "TRANSFER_OUT" || o.transaction_type === "TRANSFER_IN"
        ? "transfer" : (LUBRICANT_CHANGE_WORDS[o.transaction_type] || "change");
      return `voided the ${esc(what)} of ${b(lubQty(o.quantity, o.unit))} ${b(o.lubricant || "lubricant")} on ${b(ctx.vessel_name || "the vessel")} dated ${b(formatDateOnly(o.entry_date))}`;
    }

    // Users
    case "CREATE_USER": return `created the account ${b(target)} (${esc(ROLE_LABELS?.[n.role] || n.role || "")})`;
    case "UPDATE_USER": return `updated the account ${b(target)}`;
    case "RESET_USER_PASSWORD": return `reset the password for ${b(target)} and signed them out everywhere`;
    case "CHANGE_OWN_PASSWORD": return n.other_sessions_signed_out
      ? `changed their own password and was signed out on ${b(n.other_sessions_signed_out)} other device(s)`
      : "changed their own password";
    case "SIGN_IN": return `signed in${n.address ? ` from ${b(n.address)}` : ""}`;

    // Backups
    case "CREATE_BACKUP": return `made a backup ${b(n.filename || "")}`;
    case "DOWNLOAD_BACKUP": return `downloaded the backup ${b(n.filename || "")}`;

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
  if (entry.action === "SIGN_IN_FAILED" || entry.action === "SIGN_IN_LOCKED") {
    // Nobody is signed in yet, so the attempted username stands in for the actor.
    const n = entry.new_values || {};
    const from = n.address ? ` from <b>${esc(n.address)}</b>` : "";
    return entry.action === "SIGN_IN_LOCKED"
      ? `Sign-ins as <b>${esc(n.username || "?")}</b> paused after repeated failures${from}`
      : `Failed sign-in as <b>${esc(n.username || "?")}</b>${from}`;
  }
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
      ? when.toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      : when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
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
