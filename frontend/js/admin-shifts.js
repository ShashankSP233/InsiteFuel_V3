"use strict";
// Shift management (administrators): find a shift, correct its records
// with an impact preview, reopen or close it, and the shift archive download.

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
        shiftNameWithNote(shift),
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
      ["Shift", shiftNameWithNote(shift)],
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
    $("adminOpeningFuelCurrent").value = inputNumber(shift.opening_fuel);
    $("adminOpeningFuelProposed").value = inputNumber(shift.opening_fuel);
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
        ? documents.map((note) => `<span class="transfer-doc"><a href="#" title="${esc(note.original_filename || "")}" onclick="viewShiftAttachment(${note.attachment_id}); return false;">#${note.attachment_id}</a><button class="btn btn-sm btn-ghost" type="button" title="Remove this note" aria-label="Remove note #${note.attachment_id}" onclick="removeTransferNote(${Number(transfer.id)}, ${Number(note.id)}, () => viewAdminShift(adminSelectedShift.id))">×</button></span>`).join(" ")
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
      ? (consumption / hours).toFixed(2)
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
    $("adminOpeningFuelProposed").value = inputNumber(shift?.opening_fuel);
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
  $("adminEngineConsumption").value = inputNumber(event.consumption);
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
  $("adminProductionFuelRate").value = inputNumber(record.fuel_rate);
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
        { name: "quantity", label: "Quantity (L)", type: "number", min: 0, step: "0.01", required: true, value: transaction.quantity,
          validate: (value) => (value <= 0 ? "Quantity must be greater than zero." : "") },
        { name: "source", label: "Received from", type: "select", vesselPicker: true, options: sourceOptions, value: transaction.source_vessel_id ?? "" },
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
        { name: "quantity", label: "Quantity (L)", type: "number", min: 0, step: "0.01", required: true, value: transaction.quantity,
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
      { name: "initiated", label: "Quantity sent (L)", type: "number", min: 0, step: "0.01", required: true, value: transfer.initiated_quantity,
        validate: (value) => (value <= 0 ? "Quantity must be greater than zero." : "") },
    ];
    if (hasReceipt) {
      fields.push({ name: "received", label: "Quantity received (L)", type: "number", min: 0, step: "0.01", required: true, value: transfer.received_quantity,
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
