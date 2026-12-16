"use strict";
// Charts page (Chart.js, served from /ui/vendor).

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
