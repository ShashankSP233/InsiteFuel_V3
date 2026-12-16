"use strict";
// Soundings page.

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

    if (shift.source === "SINGLE_SHIFT") {
      missingMessage = `
        <div class="muted">
          No evening shift was worked on this day (single-shift day), so no sounding is needed.
        </div>
      `;
    } else if (count === 0) {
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
