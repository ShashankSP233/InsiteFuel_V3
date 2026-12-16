"use strict";
// Lubricant stock per vessel (administrators only). Nothing is recorded per
// shift: a change is entered when it happens — received, consumed,
// transferred to another vessel or adjusted — and takes effect at once.
// Wrong entries are voided (a reversal is recorded), never edited.

let lubricantTypes = [],
  lubVesselLubricants = [],
  lubRegisterData = null;

const LUBRICANT_KIND_LABELS = {
  OPENING: "Opening stock",
  RECEIPT: "Received",
  CONSUMPTION: "Consumed",
  TRANSFER_OUT: "Transferred out",
  TRANSFER_IN: "Transferred in",
  ADJUSTMENT_IN: "Adjustment +",
  ADJUSTMENT_OUT: "Adjustment −",
};

const lubQuantity = (value, unit) => `${f(value)} ${esc(unit || "")}`.trim();

// ------------------------------------------------------------ master list

async function loadLubricantTypes() {
  if (!isAdmin()) return;
  lubricantTypes = await api("/api/lubricants");
  renderLubricantTypes();
}

function renderLubricantTypes() {
  if (!$("lubricantTypesList")) return;
  table(
    "lubricantTypesList",
    ["Lubricant", "Unit", "", "Status"],
    lubricantTypes.map((x) => [
      esc(x.name),
      esc(x.unit),
      `<button class="btn btn-sm" type="button" onclick="editLubricant(${x.id})">Rename / unit</button>`,
      `<button class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}" type="button"
        onclick="toggleLubricantActive(${x.id})">${x.is_active ? "Active" : "Inactive"}</button>`,
    ]),
  );
}

async function createLubricant() {
  try {
    const name = $("masterLubricantName").value.trim();
    if (!name) throw Error("Enter a lubricant name.");
    const unit = $("masterLubricantUnit").value;
    await api("/api/lubricants", { method: "POST", body: JSON.stringify({ name, unit }) });
    $("masterLubricantName").value = "";
    message(`Lubricant "${name}" added.`, "success");
    await loadLubricantTypes();
  } catch (e) {
    message(e.message, "error");
  }
}

async function editLubricant(id) {
  const lub = lubricantTypes.find((x) => Number(x.id) === Number(id));
  if (!lub) return;
  const values = await openDialog({
    title: `Edit ${lub.name}`,
    message: "The unit can only be changed before any vessel has stock of it recorded.",
    fields: [
      { name: "name", label: "Name", value: lub.name, required: true, maxlength: 100 },
      { name: "unit", label: "Unit", type: "select", value: lub.unit, options: [["L", "Litres (L)"], ["kg", "Kilograms (kg)"]] },
    ],
    confirmLabel: "Save",
  });
  if (!values) return;
  const body = {};
  if (values.name.trim() !== lub.name) body.name = values.name.trim();
  if (values.unit !== lub.unit) body.unit = values.unit;
  if (!Object.keys(body).length) return;
  try {
    await api(`/api/lubricants/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    message("Lubricant updated.", "success");
    await loadLubricantTypes();
  } catch (e) {
    message(e.message, "error");
  }
}

async function toggleLubricantActive(id) {
  const lub = lubricantTypes.find((x) => Number(x.id) === Number(id));
  if (!lub) return;
  const question = lub.is_active
    ? `Deactivate "${lub.name}"?\n\nIt will no longer be offered for vessels that don't carry it yet. Vessels already carrying it keep their stock and history.`
    : `Activate "${lub.name}"?`;
  if (!await uiConfirm(question)) return;
  try {
    await api(`/api/lubricants/${id}`, { method: "PATCH", body: JSON.stringify({ is_active: !lub.is_active }) });
    message(`"${lub.name}" is now ${lub.is_active ? "inactive" : "active"}.`, "success");
    await loadLubricantTypes();
  } catch (e) {
    message(e.message, "error");
  }
}

// ------------------------------------------------------------ page

async function loadLubricantsPage() {
  const current = $("lubVessel").value;
  vesselSelect("lubVessel", vessels, "Select a vessel");
  if (current) $("lubVessel").value = current;
  if (!$("lubEntryDate").value) $("lubEntryDate").value = today();
  $("lubEntryDate").max = today();
  updateLubricantEntryForm();
  $("lubRegisterView").value = localStorage.getItem(LUB_VIEW_KEY) === "wide" ? "wide" : "stacked";
  await loadLubricantTypes();
  await loadLubricantVessel();
}

function lubSelectedVessel() {
  return Number($("lubVessel").value) || null;
}

async function loadLubricantVessel() {
  const vesselId = lubSelectedVessel();
  if (!vesselId) {
    lubVesselLubricants = [];
    lubRegisterData = null;
    $("lubBalances").innerHTML = '<div class="empty-state muted">Choose a vessel to see its lubricants.</div>';
    $("lubEntryLubricant").innerHTML = "";
    $("lubRegister").innerHTML = "";
    $("lubEntries").innerHTML = "";
    return;
  }
  lubVesselLubricants = await api(`/api/lubricants/vessels/${vesselId}`);
  renderLubricantBalances();
  $("lubEntryLubricant").innerHTML = lubVesselLubricants
    .filter((x) => x.is_active)
    .map((x) => `<option value="${x.lubricant_id}">${esc(x.name)} (${esc(x.unit)})</option>`)
    .join("") || '<option value="">Add a lubricant to this vessel first</option>';
  vesselSelect("lubEntryTo", vessels.filter((v) => Number(v.id) !== vesselId), "Select vessel");
  await loadLubricantRegister();
}

function renderLubricantBalances() {
  table(
    "lubBalances",
    ["Lubricant", "Stock", "Tracked since", "Last change", ""],
    lubVesselLubricants.map((x) => [
      `${esc(x.name)}${x.is_active ? "" : ' <span class="pill pill-gray">Not tracked</span>'}`,
      `<b>${lubQuantity(x.balance, x.unit)}</b>`,
      formatDateOnly(x.opening_date),
      x.last_change_date ? formatDateOnly(x.last_change_date) : "—",
      x.is_active
        ? `<button class="btn btn-sm btn-ghost" type="button" onclick="setVesselLubricantActive(${x.lubricant_id}, false)">Stop tracking</button>`
        : `<button class="btn btn-sm" type="button" onclick="setVesselLubricantActive(${x.lubricant_id}, true)">Track again</button>`,
    ]),
  );
  if (!lubVesselLubricants.length) {
    $("lubBalances").innerHTML = '<div class="empty-state muted">This vessel has no lubricants yet. Use "Add lubricant to vessel" to start with its current stock.</div>';
  }
}

async function addLubricantToVessel() {
  const vesselId = lubSelectedVessel();
  if (!vesselId) return message("Choose a vessel first.", "warn");
  const carried = new Set(lubVesselLubricants.map((x) => Number(x.lubricant_id)));
  const choices = lubricantTypes.filter((x) => x.is_active && !carried.has(Number(x.id)));
  const resumable = lubVesselLubricants.filter((x) => !x.is_active);
  if (!choices.length) {
    const hint = resumable.length ? ' Lubricants it stopped tracking can be resumed with "Track again".' : "";
    return message(
      lubricantTypes.length
        ? `This vessel already carries every active lubricant.${hint}`
        : "Add lubricant types first in Masters → Lubricants.",
      "warn",
    );
  }
  const vessel = vessels.find((v) => Number(v.id) === vesselId);
  const values = await openDialog({
    title: `Add lubricant to ${vessel?.name || "vessel"}`,
    message: "Enter the stock on board on the day tracking starts. Changes before that date can't be recorded.",
    fields: [
      { name: "lubricant_id", label: "Lubricant", type: "select", options: choices.map((x) => [x.id, `${x.name} (${x.unit})`]) },
      { name: "opening_quantity", label: "Stock on board", type: "number", value: 0, min: 0, step: "0.001", required: true,
        validate: (v) => (v < 0 ? "Stock can't be negative." : "") },
      { name: "opening_date", label: "As of date", type: "date", value: today(), required: true,
        validate: (v) => (v > today() ? "The date can't be in the future." : "") },
      { name: "remarks", label: "Remarks", maxlength: 500 },
    ],
    confirmLabel: "Add lubricant",
  });
  if (!values) return;
  try {
    lubVesselLubricants = await api(`/api/lubricants/vessels/${vesselId}`, {
      method: "POST",
      body: JSON.stringify({
        lubricant_id: Number(values.lubricant_id),
        opening_quantity: values.opening_quantity,
        opening_date: values.opening_date,
        remarks: values.remarks.trim() || null,
      }),
    });
    message("Lubricant added to the vessel.", "success");
    await loadLubricantVessel();
  } catch (e) {
    message(e.message, "error");
  }
}

async function setVesselLubricantActive(lubricantId, active) {
  const vesselId = lubSelectedVessel();
  const lub = lubVesselLubricants.find((x) => Number(x.lubricant_id) === Number(lubricantId));
  if (!vesselId || !lub) return;
  const question = active
    ? `Track ${lub.name} on this vessel again? Its earlier history is kept.`
    : `Stop tracking ${lub.name} on this vessel?\n\nIts history stays in the register. The stock must be zero first.`;
  if (!await uiConfirm(question)) return;
  try {
    await api(`/api/lubricants/vessels/${vesselId}/${lubricantId}`, {
      method: "PATCH",
      body: JSON.stringify({ is_active: active }),
    });
    message(active ? `${lub.name} is tracked again.` : `${lub.name} is no longer tracked on this vessel.`, "success");
    await loadLubricantVessel();
  } catch (e) {
    message(e.message, "error");
  }
}

// ------------------------------------------------------------ record a change

function updateLubricantEntryForm() {
  $("lubEntryToWrap").classList.toggle("hidden", $("lubEntryKind").value !== "TRANSFER");
}

async function recordLubricantChange() {
  const vesselId = lubSelectedVessel();
  try {
    if (!vesselId) throw Error("Choose a vessel first.");
    const lubricantId = Number($("lubEntryLubricant").value);
    if (!lubricantId) throw Error("Add a lubricant to this vessel first.");
    const entryDate = $("lubEntryDate").value;
    if (!entryDate) throw Error("Enter the date of the change.");
    if (entryDate > today()) throw Error("The date can't be in the future.");
    const quantity = Number($("lubEntryQuantity").value);
    if (!(quantity > 0)) throw Error("Enter a quantity greater than zero.");
    const kind = $("lubEntryKind").value;
    const toVesselId = kind === "TRANSFER" ? Number($("lubEntryTo").value) || null : null;
    if (kind === "TRANSFER" && !toVesselId) throw Error("Choose the vessel the lubricant goes to.");

    const lub = lubVesselLubricants.find((x) => Number(x.lubricant_id) === lubricantId);
    const vessel = vessels.find((v) => Number(v.id) === vesselId);
    const toVessel = vessels.find((v) => Number(v.id) === toVesselId);
    const amount = `${f(quantity)} ${lub?.unit || ""} of ${lub?.name || "lubricant"}`;
    const what = {
      RECEIPT: `${vessel?.name} received ${amount}`,
      CONSUMPTION: `${vessel?.name} used ${amount}`,
      TRANSFER: `${vessel?.name} transferred ${amount} to ${toVessel?.name}`,
      ADJUSTMENT_IN: `Increase ${vessel?.name}'s ${lub?.name} stock by ${f(quantity)} ${lub?.unit || ""}`,
      ADJUSTMENT_OUT: `Reduce ${vessel?.name}'s ${lub?.name} stock by ${f(quantity)} ${lub?.unit || ""}`,
    }[kind];
    if (!await uiConfirm(`${what} on ${formatDateOnly(entryDate)}.`, { title: "Record change", confirmLabel: "Record" })) return;

    await api("/api/lubricants/entries", {
      method: "POST",
      body: JSON.stringify({
        vessel_id: vesselId,
        lubricant_id: lubricantId,
        entry_date: entryDate,
        kind,
        quantity,
        to_vessel_id: toVesselId,
        remarks: $("lubEntryRemarks").value.trim() || null,
      }),
    });
    $("lubEntryQuantity").value = "";
    $("lubEntryRemarks").value = "";
    message("Change recorded.", "success");
    await loadLubricantVessel();
  } catch (e) {
    message(e.message, "error");
  }
}

// ------------------------------------------------------------ register

function lubRegisterQuery() {
  const vesselId = lubSelectedVessel();
  const from = $("lubFrom").value;
  const to = $("lubTo").value;
  if (from && to && from > to) throw Error("The From date must be on or before the To date.");
  return params({ vessel_id: vesselId, from_date: from, to_date: to });
}

async function loadLubricantRegister() {
  try {
    if (!lubSelectedVessel()) return;
    lubRegisterData = await api(`/api/lubricants/register?${lubRegisterQuery()}`);
    renderLubricantRegister();
  } catch (e) {
    message(e.message, "error");
  }
}

// Two layouts. "stacked" (default): one narrow table per lubricant, listed
// down the page, so a vessel with many lubricants needs no sideways
// scrolling. "wide": all lubricants side by side, like the paper register
// and the Excel export.
const LUB_VIEW_KEY = "insitefuel.lubRegisterView";

function changeLubricantRegisterView() {
  localStorage.setItem(LUB_VIEW_KEY, $("lubRegisterView").value);
  if (lubRegisterData) renderLubricantRegister();
}

// The lubricants the register shows: all, or the one picked in the filter.
function lubRegisterLubricants() {
  const data = lubRegisterData;
  const filter = $("lubRegisterLubricant");
  const keep = filter.value;
  filter.innerHTML = '<option value="">All lubricants</option>' + data.lubricants
    .map((l) => `<option value="${l.id}">${esc(l.name)} (${esc(l.unit)})</option>`)
    .join("");
  if (data.lubricants.some((l) => String(l.id) === keep)) filter.value = keep;
  return filter.value ? data.lubricants.filter((l) => String(l.id) === filter.value) : data.lubricants;
}

function renderLubricantRegister() {
  const data = lubRegisterData;
  if (!data) return;
  const box = $("lubRegister");
  if (!data.lubricants.length) {
    box.className = "lub-stack mt8";
    box.innerHTML = '<div class="empty-state muted">No lubricants on this vessel yet.</div>';
    $("lubEntries").innerHTML = "";
    return;
  }
  const lubs = lubRegisterLubricants();
  const wide = $("lubRegisterView").value === "wide";
  box.className = wide ? "table-wrap lub-register mt8" : "lub-stack mt8";
  box.innerHTML = wide ? lubWideRegisterHtml(data, lubs) : lubStackedRegisterHtml(data, lubs);
  renderLubricantEntries();
}

const lubNum = (v) => (n(v) ? f(v) : "");
const lubStockLabel = () => ($("lubTo").value ? `Stock on ${formatDateOnly($("lubTo").value)}` : "Current stock");

function lubStackedRegisterHtml(data, lubs) {
  return lubs.map((l) => {
    const key = String(l.id);
    const rows = data.rows.filter((row) => row.cells[key]);
    const head = `<div class="lub-block-head">
        <span class="lub-block-name">${esc(l.name)} <span class="muted">(${esc(l.unit)})</span></span>
        ${l.is_active ? "" : '<span class="pill pill-gray">Not tracked</span>'}
        <span class="lub-block-stock">${esc(lubStockLabel())}: <b>${f(data.closing[key])} ${esc(l.unit)}</b></span>
      </div>`;
    if (!rows.length) {
      return `<div class="lub-block">${head}<div class="muted lub-block-empty">No changes in this period.</div></div>`;
    }
    const body = rows.map((row) => {
      const c = row.cells[key];
      return `<tr>
          <td>${esc(formatDateOnly(row.date))}</td>
          <td class="num">${f(c.opening)}</td>
          <td class="num">${lubNum(c.received)}</td>
          <td class="num">${lubNum(c.consumption)}</td>
          <td class="num">${lubNum(c.transferred)}</td>
          <td class="num"><b>${f(c.balance)}</b></td>
          <td class="lub-remarks">${esc(c.remarks)}</td>
        </tr>`;
    }).join("");
    return `<div class="lub-block">${head}<div class="table-wrap"><table>
        <thead><tr><th>Date</th><th class="num">Opening</th><th class="num">Received</th><th class="num">Consumption</th>
          <th class="num">Transferred</th><th class="num">Balance</th><th>Remarks</th></tr></thead>
        <tbody>${body}</tbody></table></div></div>`;
  }).join("");
}

function lubWideRegisterHtml(data, lubs) {
  const subHeads = ["Opening", "Received", "Consumption", "Transferred", "Balance", "Remarks"];
  const head1 = `<tr><th rowspan="2" class="lub-date">Date</th>${lubs
    .map((l, i) => `<th colspan="6" class="lub-group lub-group-${i % 2}">${esc(l.name)} (${esc(l.unit)})</th>`)
    .join("")}</tr>`;
  const head2 = `<tr>${lubs
    .map((l, i) => subHeads.map((h) => `<th class="lub-sub lub-group-${i % 2}${h === "Remarks" ? "" : " num"}">${h}</th>`).join(""))
    .join("")}</tr>`;
  const ids = new Set(lubs.map((l) => String(l.id)));
  const rows = data.rows.filter((row) => Object.keys(row.cells).some((k) => ids.has(k)));

  const carried = {};
  lubs.forEach((l) => { carried[l.id] = n(data.start[String(l.id)]); });
  const body = rows.map((row) => {
    const cells = lubs.map((l, i) => {
      const cell = row.cells[String(l.id)];
      const g = `lub-group-${i % 2}`;
      if (!cell) {
        // No change that day: show the stock carried forward, greyed.
        return `<td class="${g}" colspan="4"></td><td class="num muted-num ${g}">${f(carried[l.id])}</td><td class="${g}"></td>`;
      }
      carried[l.id] = n(cell.balance);
      return [
        `<td class="num ${g}">${f(cell.opening)}</td>`,
        `<td class="num ${g}">${lubNum(cell.received)}</td>`,
        `<td class="num ${g}">${lubNum(cell.consumption)}</td>`,
        `<td class="num ${g}">${lubNum(cell.transferred)}</td>`,
        `<td class="num ${g}"><b>${f(cell.balance)}</b></td>`,
        `<td class="lub-remarks ${g}">${esc(cell.remarks)}</td>`,
      ].join("");
    }).join("");
    return `<tr><td class="lub-date">${esc(formatDateOnly(row.date))}</td>${cells}</tr>`;
  }).join("");
  const closing = `<tr class="lub-closing"><td class="lub-date">${esc(lubStockLabel())}</td>${lubs
    .map((l, i) => `<td class="lub-group-${i % 2}" colspan="4"></td><td class="num lub-group-${i % 2}"><b>${f(data.closing[String(l.id)])}</b></td><td class="lub-group-${i % 2}"></td>`)
    .join("")}</tr>`;
  const empty = rows.length ? "" : `<tr><td colspan="${1 + lubs.length * 6}" class="muted">No changes in this period.</td></tr>`;
  return `<table><thead>${head1}${head2}</thead><tbody>${body}${empty}${closing}</tbody></table>`;
}

function renderLubricantEntries() {
  const data = lubRegisterData;
  const names = Object.fromEntries(data.lubricants.map((l) => [String(l.id), l]));
  const only = $("lubRegisterLubricant").value;
  const rows = [...data.entries].reverse().filter((e) => !only || String(e.lubricant_id) === only).map((e) => {
    const lub = names[String(e.lubricant_id)] || {};
    let kind = LUBRICANT_KIND_LABELS[e.transaction_type] || e.transaction_type;
    if (e.transaction_type === "TRANSFER_OUT" && e.counterparty_vessel_name) kind = `Transferred to ${e.counterparty_vessel_name}`;
    if (e.transaction_type === "TRANSFER_IN" && e.counterparty_vessel_name) kind = `Transferred from ${e.counterparty_vessel_name}`;
    let status = "";
    if (e.is_reversal) status = '<span class="pill pill-gray">Reversal</span>';
    else if (e.is_voided) status = '<span class="pill pill-bad">Voided</span>';
    const canVoid = !e.is_reversal && !e.is_voided && e.transaction_type !== "OPENING";
    return [
      esc(formatDateOnly(e.entry_date)),
      esc(lub.name || ""),
      `${esc(kind)} ${status}`,
      lubQuantity(e.quantity, lub.unit),
      esc(e.remarks || ""),
      esc(e.created_by || ""),
      canVoid ? `<button class="btn btn-sm btn-danger" type="button" onclick="voidLubricantEntry(${e.id})">Void</button>` : "",
    ];
  });
  table("lubEntries", ["Date", "Lubricant", "Change", "Quantity", "Remarks", "Recorded by", ""], rows);
}

async function voidLubricantEntry(id) {
  const entry = lubRegisterData?.entries.find((e) => Number(e.id) === Number(id));
  if (!entry) return;
  const lub = lubRegisterData.lubricants.find((l) => Number(l.id) === Number(entry.lubricant_id));
  const isTransfer = entry.transaction_type === "TRANSFER_OUT" || entry.transaction_type === "TRANSFER_IN";
  const values = await openDialog({
    title: "Void entry",
    message: `${LUBRICANT_KIND_LABELS[entry.transaction_type]}: ${f(entry.quantity)} ${lub?.unit || ""} of ${lub?.name || "lubricant"} on ${formatDateOnly(entry.entry_date)}.`
      + (isTransfer ? `\n\nBoth sides of the transfer are cancelled, on this vessel and on ${entry.counterparty_vessel_name || "the other vessel"}.` : "")
      + "\n\nA reversal is recorded on the same date; the entry stays visible as voided.",
    fields: [{ name: "reason", label: "Reason", type: "textarea", required: true, maxlength: 480 }],
    confirmLabel: "Void entry",
    danger: true,
  });
  if (!values) return;
  try {
    await api(`/api/lubricants/entries/${id}/void`, {
      method: "POST",
      body: JSON.stringify({ reason: values.reason.trim() }),
    });
    message("Entry voided.", "success");
    await loadLubricantVessel();
  } catch (e) {
    message(e.message, "error");
  }
}

async function exportLubricantRegister() {
  try {
    if (!lubSelectedVessel()) throw Error("Choose a vessel first.");
    const r = await fetch(`/api/lubricants/register.xlsx?${lubRegisterQuery()}`, {
      headers: { Authorization: `Bearer ${token()}` },
    });
    if (!r.ok) throw Error("Export failed. Try again.");
    const match = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") || "");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await r.blob());
    a.download = match ? match[1] : "lubricants.xlsx";
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    message(e.message, "error");
  }
}
