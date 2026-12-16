"use strict";
// Transfers page: transfers between vessels, their approval and voiding,
// fuel issues to untracked vessels and the two reports.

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
