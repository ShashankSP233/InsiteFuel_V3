"use strict";
// Shift attachments: bills, transfer notes and sounding photos.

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

// Remove a transfer note attached by mistake (e.g. the wrong picture).
// The server allows it for the uploader while the shift is open, and for
// administrators at any time; the file itself is kept and the removal is
// audited. An approved transfer still needs a note before the shift closes.
async function removeTransferNote(transferId, linkId, afterRemove = loadShiftAttachments) {
  try {
    const reason = await uiPrompt(
      `Why remove this note from Transfer #${transferId}? Upload the right note afterwards, because the shift can't close while an approved transfer has none.`,
      "Wrong picture attached",
      { title: "Remove transfer note", required: true, confirmLabel: "Remove note", danger: true },
    );
    if (reason === null) return;
    await api(`/api/transfers/${Number(transferId)}/attachments/${Number(linkId)}`, {
      method: "DELETE",
      body: JSON.stringify({ reason: reason.trim() }),
    });
    message(`Transfer note removed from Transfer #${transferId}.`, "success");
    await afterRemove();
  } catch (e) {
    message(e.message, "error");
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
            `Note ${index + 1} of 5` +
            (note.original_filename ? ` (${note.original_filename})` : ""),
          attachment_id: note.attachment_id,
          delete_action: isAdmin() || canCorrectOwnEntry(note.uploaded_by_user_id)
            ? `removeTransferNote(${Number(transfer.id)}, ${Number(note.id)})`
            : null,
          delete_label: "Remove",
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
              ${item.delete_action ? `<button class="btn btn-sm btn-danger" type="button" onclick="${item.delete_action}">${item.delete_label || "Delete"}</button>` : ""}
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
