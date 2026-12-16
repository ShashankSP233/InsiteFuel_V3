"use strict";
// Sign-in, start-up and event wiring. Loaded last: it runs code at load
// time that uses functions from every other file.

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

async function changeOwnPassword() {
  closeNavMenus();
  const values = await openDialog({
    title: "Change your password",
    message: "You stay signed in here; you will be signed out anywhere else you are signed in.",
    confirmLabel: "Change password",
    fields: [
      { name: "current", label: "Current password", type: "password", required: true, autocomplete: "current-password" },
      {
        name: "next", label: "New password", type: "password", required: true, autocomplete: "new-password",
        help: "At least 8 characters.",
        validate: (value, all) => value.length < 8
          ? "Use at least 8 characters."
          : value === all.current ? "Choose a password different from the current one." : "",
      },
      {
        name: "repeat", label: "Repeat new password", type: "password", required: true, autocomplete: "new-password",
        validate: (value, all) => (value !== all.next ? "The two new passwords do not match." : ""),
      },
    ],
  });
  if (!values) return;
  try {
    const r = await api("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({ current_password: values.current, new_password: values.next }),
    });
    message(r.message, "success");
  } catch (e) {
    message(e.message, "error");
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
