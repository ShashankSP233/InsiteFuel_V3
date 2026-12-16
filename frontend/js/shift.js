"use strict";
// Fuel shift page: open/load a shift, receipts, engine running,
// corrections of your own entries, the close checklist and closing.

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
  if (isAdmin()) loadLubricantTypes().catch((e) => message(e.message, "error"));
  renderShiftArchiveVessels();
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
      const single = singleShiftDayWanted(body.shift_name);
      const create = await uiConfirm(
        `${label} has not been started.\nStart it now? Its opening fuel is carried forward from the previous shift.${single ? SINGLE_SHIFT_NOTE : ""}`,
        { title: "Start this shift?", confirmLabel: "Start shift" },
      );
      if (!create) return;
      s = await api("/api/fuel/shift/open", { method: "POST", body: JSON.stringify({ ...body, single_shift_day: single }) });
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
  $("openingFuel").value = inputNumber(s.opening_fuel);
  populateShiftProductionFields();
  updateOpeningFuelPermission();
  updateShiftFormForVessel();
  renderShiftSummary(s);
  updateSingleShiftDayControl();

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
    const single = singleShiftDayWanted(next.shift_name);
    if (!(await uiConfirm(`Start ${label}?\nOpening fuel is carried forward from the previous shift.${single ? SINGLE_SHIFT_NOTE : ""}`, { title: "Start next shift", confirmLabel: "Start shift" }))) return;
    const s = await api("/api/fuel/shift/open", {
      method: "POST",
      body: JSON.stringify({ vessel_id: vesselId, ...next, single_shift_day: single }),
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
    $("openingFuel").value = inputNumber(s.opening_fuel);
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
    ...(shift.single_shift_day ? [item("Day", "Only shift today")] : []),
    ...(shift.source === "SINGLE_SHIFT" ? [item("Evening", "Not worked (single-shift day)")] : []),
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
  updateSingleShiftDayControl();
}

// "Only one shift today": set on a MORNING. Nothing happens to the evening
// until the morning closes; then an empty evening is recorded and closed, so
// the morning's fuel entries are not locked by a later shift meanwhile.
const SINGLE_SHIFT_NOTE =
  "\n\nOnly one shift today: when this morning shift is closed, the evening shift is recorded as not worked (opened and closed automatically, with no entries).";

function singleShiftDayWanted(shiftName) {
  return shiftName === "MORNING" && Boolean($("singleShiftDay")?.checked);
}

function updateSingleShiftDayControl() {
  const wrap = $("singleShiftDayWrap");
  const box = $("singleShiftDay");
  if (!wrap || !box) return;
  if (!activeShift) {
    // Applies to the next MORNING that is started from this form.
    wrap.classList.remove("hidden", "is-disabled");
    box.disabled = false;
    return;
  }
  const isMorning = activeShift.shift_name === "MORNING";
  wrap.classList.toggle("hidden", !isMorning);
  box.checked = isMorning && Boolean(activeShift.single_shift_day);
  const editable = isMorning && activeShift.status === "OPEN";
  box.disabled = !editable;
  wrap.classList.toggle("is-disabled", !editable);
}

async function changeSingleShiftDay() {
  const box = $("singleShiftDay");
  if (!activeShift) return; // remembered until a morning is started
  if (activeShift.shift_name !== "MORNING" || activeShift.status !== "OPEN") {
    updateSingleShiftDayControl();
    return;
  }
  try {
    activeShift = await api(`/api/fuel/shift/${activeShift.id}/single-shift-day`, {
      method: "PATCH",
      body: JSON.stringify({ single_shift_day: box.checked }),
    });
    message(
      box.checked
        ? "Marked as the only shift today. The evening shift will be recorded as not worked when this shift is closed."
        : "No longer the only shift today.",
      "success",
    );
    await loadShiftReport();
  } catch (e) {
    message(e.message, "error");
    updateSingleShiftDayControl();
  }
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
    </li>`).join("")}</ul>${activeShift?.single_shift_day
      ? '<div class="muted mt8">Only shift today: closing it also records the evening shift as not worked.</div>'
      : ""}`;
}
async function loadShiftReport() {
  try {
    if (!activeShift) return;

    const r = await api(`/api/fuel/shift/${activeShift.id}/report`);
    activeShift = r.shift;
    populateShiftProductionFields();
    updateSingleShiftDayControl();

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
        { name: "quantity", label: "Quantity (L)", type: "number", min: 0, step: "0.01", value: t.quantity, required: true,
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
        { name: "lph", label: "Rate (L/hr)", type: "number", min: 0, step: "0.01", value: event.lph_rate, required: true },
        { name: "consumption", label: "Consumption (L)", type: "number", min: 0, step: "0.01", value: "",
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
        { name: "quantity", label: "Quantity (L)", type: "number", min: 0, step: "0.01", required: true,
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
    $("openingFuel").value = inputNumber(correctedShift.opening_fuel);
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
        <input id="engine-consumption-${rowId}" data-field="consumption" type="number" min="0" step="0.01" oninput="calculateEngineRate(${rowId})">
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

  lphField.value = lph.toFixed(2);

  display.textContent = `Calculated ${hours.toFixed(2)} hours × ${f(lph)} L/hr = ${litres(consumption)} L`;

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
