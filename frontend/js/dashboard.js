"use strict";
// Dashboard page and its CSV / Excel / PDF export.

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
