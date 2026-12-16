"use strict";
// Masters page: projects, sites, vessels, vessel types and equipment.

async function createProject() {
  try {
    const name = $("masterProjectName").value.trim();
    const code = $("masterProjectCode").value.trim();

    if (!name) {
      throw Error("Project name is required.");
    }

    if (!code) {
      throw Error("Project code is required.");
    }

    await api("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name,
        code,
      }),
    });

    $("masterProjectName").value = "";
    $("masterProjectCode").value = "";

    message("Project created successfully.", "success");

    await loadMaster();

  } catch (e) {
    message(e.message, "error");
  }
}
async function createEquipment() {
  try {
    const name = $("masterEquipmentName").value.trim();
    const equipmentType = $("masterEquipmentType").value;
    const code = $("masterEquipmentCode").value.trim();
    const vesselId = n($("masterEquipmentVessel").value);

    if (!name) {
      throw Error("Equipment name is required.");
    }

    if (!equipmentType) {
      throw Error("Select an equipment type.");
    }

    if (!code) {
      throw Error("Equipment code is required.");
    }

    if (!vesselId) {
      throw Error("Select a vessel.");
    }

    await api("/api/equipment", {
      method: "POST",
      body: JSON.stringify({
        name,
        equipment_type: equipmentType,
        code,
        vessel_id: vesselId,
      }),
    });

    $("masterEquipmentName").value = "";
    $("masterEquipmentCode").value = "";

    message("Equipment created successfully.", "success");

    await loadMaster();

  } catch (e) {
    message(e.message, "error");
  }
}

async function updateVesselThreshold() {
  try {
    const vesselId = n($("masterThresholdVessel").value);
    const value = n($("masterThresholdValue").value);

    if (!vesselId) {
      throw Error("Select a vessel.");
    }

    if (value < 0) {
      throw Error("Threshold cannot be negative.");
    }

    await api(`/api/vessels/${vesselId}/threshold`, {
      method: "PUT",
      body: JSON.stringify({
        fuel_threshold_litres: value,
      }),
    });

    message("Fuel threshold updated.", "success");

    await loadMaster();

  } catch (e) {
    message(e.message, "error");
  }
}

// Vessel name with its code, so the equipment list can be filtered by either.
function masterVesselLabel(id) {
  const vessel = vessels.find((v) => Number(v.id) === Number(id));
  return vessel ? `${esc(vessel.name)} <span class="muted">(${esc(vessel.code)})</span>` : `Vessel ${esc(id)}`;
}

function renderMasters() {
  // -----------------------------
  // VESSEL TYPES (admin only)
  // -----------------------------
  table(
    "vesselTypesList",
    ["Type", "Vessels using it", "Advancement & dredging hours at close", "Status"],
    vesselTypes.map((x) => [
      esc(x.name),
      x.vessel_count,
      `<button class="btn btn-sm" type="button"
        onclick="toggleVesselTypeDredgingData(${x.id}, ${Boolean(x.requires_dredging_data)})">
        ${x.requires_dredging_data ? "Required" : "Not required"}
      </button>`,
      `<button
        class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
        onclick="toggleVesselTypeActive(${x.id}, ${x.is_active})">
        ${x.is_active ? "Active" : "Inactive"}
      </button>`,
    ]),
  );

  // -----------------------------
  // PROJECTS
  // -----------------------------
  table(
    "projectsList",
    ["ID", "Name", "Code", "Description", "Status", "Actions"],
    projects.map((x) => [
      x.id,
      esc(x.name),
      esc(x.code),
      esc(x.description || ""),
      `<button
        class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
        onclick="toggleProjectActive(${x.id}, ${x.is_active})">
        ${x.is_active ? "Active" : "Inactive"}
      </button>`,
      `<button
        class="btn btn-sm btn-warn"
        onclick="editProject(${x.id})">
        Edit
      </button>`,
    ]),
  );


    // -----------------------------
  // SITES
  // -----------------------------
  table(
    "sitesList",
    ["Project", "Site", "Code", "Status", "Actions"],
    sites.map((x) => {
      const project = projects.find(
        (p) => Number(p.id) === Number(x.project_id),
      );

      return [
        project
          ? `${esc(project.name)} (${esc(project.code)})`
          : `Project ${x.project_id}`,
        esc(x.name),
        esc(x.site_code),
        `<button
          class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
          onclick="toggleSiteActive(${x.id}, ${x.is_active})">
          ${x.is_active ? "Active" : "Inactive"}
        </button>`,
        `<button
          class="btn btn-sm btn-warn"
          onclick="editSite(${x.id})">
          Edit
        </button>`,
      ];
    }),
  );


  // -----------------------------
  // VESSELS
  // -----------------------------
  table(
    "vesselsList",
    ["ID", "Project", "Site", "Vessel", "Code", "Type", "Manual min. (L)", "Status", "Actions"],
    vessels.map((x) => {
      const project = projects.find(
        (p) => Number(p.id) === Number(x.project_id),
      );

      const site = sites.find(
        (s) => Number(s.id) === Number(x.site_id),
      );

      return [
        x.id,
        project
          ? `${esc(project.name)} (${esc(project.code)})`
          : `Project ${x.project_id}`,
        site
          ? `${esc(site.name)} (${esc(site.site_code)})`
          : "No site assigned",
        esc(x.name),
        esc(x.code),
        esc(x.vessel_type),
        litres(x.fuel_threshold_litres),
        `<button
          class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
          onclick="toggleVesselActive(${x.id}, ${x.is_active})">
          ${x.is_active ? "Active" : "Inactive"}
        </button>`,
        `<button
          class="btn btn-sm btn-warn"
          onclick="editVessel(${x.id})">
          Edit
        </button>`,
      ];
    }),
  );

  // -----------------------------
  // EQUIPMENT
  // -----------------------------
  table(
    "equipmentList",
    ["ID", "Vessel", "Equipment", "Type", "Code", "Status", "Actions"],
    equipment.map((x) => [
      x.id,
      masterVesselLabel(x.vessel_id),
      esc(x.name),
      esc(x.equipment_type),
      esc(x.code),
      `<button
        class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
        onclick="toggleEquipmentActive(${x.id}, ${x.is_active})">
        ${x.is_active ? "Active" : "Inactive"}
      </button>`,
      `<button
        class="btn btn-sm btn-warn"
        onclick="editEquipment(${x.id})">
        Edit
      </button>`,
    ]),
  );
}


// ============================================================
// PROJECTS
// ============================================================

function addProject() {
  const tableEl = document.querySelector("#projectsList table");
  if (!tableEl) return;

  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  // Prevent multiple add rows
  if (tbody.querySelector(".new-project-row")) return;

  const row = document.createElement("tr");
  row.className = "new-project-row";

  row.innerHTML = `
    <td>New</td>
    <td>
      <input
        type="text"
        id="newProjectName"
        placeholder="Project name"
      />
    </td>
    <td>
      <input
        type="text"
        id="newProjectCode"
        placeholder="Code"
      />
    </td>
    <td>
      <input
        type="text"
        id="newProjectDescription"
        placeholder="Description"
      />
    </td>
    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveNewProject()">
        Save
      </button>
    </td>
    <td>
      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  tbody.prepend(row);

  document.querySelector("#newProjectName")?.focus();
}


async function saveNewProject() {
  try {
    const name = document.querySelector("#newProjectName")?.value.trim();
    const code = document.querySelector("#newProjectCode")?.value.trim();
    const description =
      document.querySelector("#newProjectDescription")?.value.trim();

    if (!name) {
      throw Error("Project name is required.");
    }

    if (!code) {
      throw Error("Project code is required.");
    }

    await api("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name,
        code,
        description: description || null,
      }),
    });

    message("Project created successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function editProject(id) {
  const project = projects.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!project) {
    message("Project not found.", "error");
    return;
  }

  const tableEl = document.querySelector("#projectsList table");
  if (!tableEl) return;

  const rows = Array.from(
    tableEl.querySelectorAll("tbody tr"),
  );

  const row = rows.find(
    (r) => r.children[0]?.textContent.trim() === String(id),
  );

  if (!row) return;

  row.innerHTML = `
    <td>${project.id}</td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editProjectName_${id}"
        value="${esc(project.name || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editProjectCode_${id}"
        value="${esc(project.code || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editProjectDescription_${id}"
        value="${esc(project.description || "")}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editProjectStatus_${id}">
        <option value="true" ${project.is_active ? "selected" : ""}>
          Active
        </option>
        <option value="false" ${!project.is_active ? "selected" : ""}>
          Inactive
        </option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveProject(${id})">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  document
    .querySelector(`#editProjectName_${id}`)
    ?.focus();
}


async function saveProject(id) {
  try {
    const name = document
      .querySelector(`#editProjectName_${id}`)
      ?.value.trim();

    const code = document
      .querySelector(`#editProjectCode_${id}`)
      ?.value.trim();

    const description = document
      .querySelector(`#editProjectDescription_${id}`)
      ?.value.trim();

    const isActive =
      document
        .querySelector(`#editProjectStatus_${id}`)
        ?.value === "true";

    if (!name) {
      throw Error("Project name is required.");
    }

    if (!code) {
      throw Error("Project code is required.");
    }

    const confirmed = await uiConfirm(
      `Save changes to project "${name}"?`,
    );

    if (!confirmed) return;

    await api(`/api/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        name,
        code,
        description: description || null,
        is_active: isActive,
      }),
    });

    message("Project updated successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function createVesselType() {
  try {
    const name = $("masterVesselTypeName").value.trim();
    if (!name) throw Error("Enter a vessel type name.");
    await api("/api/vessel-types", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    $("masterVesselTypeName").value = "";
    message(`Vessel type "${name}" added.`, "success");
    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}

async function toggleVesselTypeActive(id, currentlyActive) {
  const type = vesselTypes.find((x) => Number(x.id) === Number(id));
  if (!type) return;
  const action = currentlyActive ? "Deactivate" : "Activate";
  const note = currentlyActive
    ? "\n\nIt will no longer be offered for new vessels. Vessels already using it keep it."
    : "";
  if (!await uiConfirm(`${action} vessel type "${type.name}"?${note}`)) return;
  try {
    await api(`/api/vessel-types/${id}`, {
      method: "PUT",
      body: JSON.stringify({ is_active: !currentlyActive }),
    });
    message(`Vessel type "${type.name}" is now ${currentlyActive ? "inactive" : "active"}.`, "success");
    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}

async function toggleVesselTypeDredgingData(id, currentlyRequired) {
  const type = vesselTypes.find((x) => Number(x.id) === Number(id));
  if (!type) return;
  const question = currentlyRequired
    ? `Stop requiring advancement and dredging hours when closing shifts of "${type.name}" vessels?`
    : `Require advancement and dredging hours before closing shifts of "${type.name}" vessels?`;
  if (!await uiConfirm(`${question}\n\nThis applies to shifts closed from now on; closed shifts are not changed.`)) return;
  try {
    await api(`/api/vessel-types/${id}`, {
      method: "PUT",
      body: JSON.stringify({ requires_dredging_data: !currentlyRequired }),
    });
    message(`"${type.name}": advancement and dredging hours are now ${currentlyRequired ? "optional" : "required"} at shift close.`, "success");
    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}

async function toggleProjectActive(id, currentlyActive) {
  const project = projects.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!project) {
    message("Project not found.", "error");
    return;
  }

  const newStatus = !currentlyActive;

  const confirmed = await uiConfirm(
    `${newStatus ? "Activate" : "Deactivate"} project "${project.name}"?`,
  );

  if (!confirmed) return;

  try {
    await api(`/api/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: project.name,
        code: project.code,
        description: project.description || null,
        is_active: newStatus,
      }),
    });

    message(
      `Project "${project.name}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success",
    );

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}



// ============================================================
// SITES
// ============================================================

function addSite() {
  const tableEl = document.querySelector("#sitesList table");
  if (!tableEl) return;

  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  // Prevent multiple add rows
  if (tbody.querySelector(".new-site-row")) return;

  const projectOptions = projects
    .filter((p) => p.is_active !== false)
    .map(
      (p) => `
        <option value="${p.id}">
          ${esc(p.name)} (${esc(p.code)})
        </option>
      `,
    )
    .join("");

  const row = document.createElement("tr");
  row.className = "new-site-row";

  row.innerHTML = `
    <td>
      <select
        class="master-inline-input"
        id="newSiteProject">
        <option value="">Select Project</option>
        ${projectOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="newSiteName"
        placeholder="Site name"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="newSiteCode"
        placeholder="Site code"
      />
    </td>

    <td>
      <span class="muted">Active</span>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveNewSite()">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  tbody.prepend(row);

  document.querySelector("#newSiteProject")?.focus();
}


async function saveNewSite() {
  try {
    const projectId = Number(
      document.querySelector("#newSiteProject")?.value,
    );

    const name =
      document.querySelector("#newSiteName")?.value.trim();

    const siteCode =
      document.querySelector("#newSiteCode")?.value.trim();

    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw Error("Please select a project.");
    }

    if (!name) {
      throw Error("Site name is required.");
    }

    if (!siteCode) {
      throw Error("Site code is required.");
    }

    await api("/api/sites", {
      method: "POST",
      body: JSON.stringify({
        project_id: projectId,
        name,
        site_code: siteCode,
        is_active: true,
      }),
    });

    message("Site created successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function editSite(id) {
  const site = sites.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!site) {
    message("Site not found.", "error");
    return;
  }

  const tableEl = document.querySelector("#sitesList table");
  if (!tableEl) return;

  const rows = Array.from(
    tableEl.querySelectorAll("tbody tr"),
  );

  const row = rows.find((r) => {
    const editButton = r.querySelector(
      `button[onclick="editSite(${id})"]`,
    );

    return !!editButton;
  });

  if (!row) return;

  const projectOptions = projects
    .filter((p) => p.is_active !== false || Number(p.id) === Number(site.project_id))
    .map(
      (p) => `
        <option
          value="${p.id}"
          ${Number(p.id) === Number(site.project_id) ? "selected" : ""}>
          ${esc(p.name)} (${esc(p.code)})
        </option>
      `,
    )
    .join("");

  row.innerHTML = `
    <td>
      <select
        class="master-inline-input"
        id="editSiteProject_${id}">
        ${projectOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editSiteName_${id}"
        value="${esc(site.name || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editSiteCode_${id}"
        value="${esc(site.site_code || "")}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editSiteStatus_${id}">
        <option
          value="true"
          ${site.is_active ? "selected" : ""}>
          Active
        </option>

        <option
          value="false"
          ${!site.is_active ? "selected" : ""}>
          Inactive
        </option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveSite(${id})">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  document
    .querySelector(`#editSiteName_${id}`)
    ?.focus();
}


async function saveSite(id) {
  try {
    const projectId = Number(
      document.querySelector(`#editSiteProject_${id}`)?.value,
    );

    const name = document
      .querySelector(`#editSiteName_${id}`)
      ?.value.trim();

    const siteCode = document
      .querySelector(`#editSiteCode_${id}`)
      ?.value.trim();

    const isActive =
      document.querySelector(`#editSiteStatus_${id}`)?.value ===
      "true";

    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw Error("Please select a project.");
    }

    if (!name) {
      throw Error("Site name is required.");
    }

    if (!siteCode) {
      throw Error("Site code is required.");
    }

    const confirmed = await uiConfirm(
      `Save changes to site "${name}"?`,
    );

    if (!confirmed) return;

    await api(`/api/sites/${id}`, {
      method: "PUT",
      body: JSON.stringify({
        project_id: projectId,
        name,
        site_code: siteCode,
        is_active: isActive,
      }),
    });

    message("Site updated successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function toggleSiteActive(id, currentlyActive) {
  const site = sites.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!site) {
    message("Site not found.", "error");
    return;
  }

  const newStatus = !currentlyActive;

  const confirmed = await uiConfirm(
    `${newStatus ? "Activate" : "Deactivate"} site "${site.name}"?`,
  );

  if (!confirmed) return;

  try {
    await api(`/api/sites/${id}`, {
      method: "PUT",
      body: JSON.stringify({
        project_id: site.project_id,
        name: site.name,
        site_code: site.site_code,
        is_active: newStatus,
      }),
    });

    message(
      `Site "${site.name}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success",
    );

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// VESSELS
// ============================================================
// Active vessel types from the admin-managed master list. `current` keeps a
// vessel's existing type selectable even after that type is deactivated.
function vesselTypeNames(current = "") {
  const names = vesselTypes.filter((t) => t.is_active).map((t) => t.name);
  if (current && !names.includes(current)) names.push(current);
  return names;
}


function addVessel() {
  const tableEl = document.querySelector("#vesselsList table");
  if (!tableEl) return;

  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  if (tbody.querySelector(".new-vessel-row")) return;

  const projectOptions = projects
    .filter((p) => p.is_active !== false)
    .map(
      (p) =>
        `<option value="${p.id}">
          ${esc(p.name)} (${esc(p.code)})
        </option>`,
    )
    .join("");

  const typeOptions = vesselTypeNames()
    .map(
      (type) =>
        `<option value="${esc(type)}">${esc(type)}</option>`,
    )
    .join("");

  const row = document.createElement("tr");
  row.className = "new-vessel-row";

  row.innerHTML = `
    <td>New</td>

    <td>
      <select
        id="newVesselProject"
        onchange="populateNewVesselSites()">
        <option value="">Select Project</option>
        ${projectOptions}
      </select>
    </td>

    <td>
      <select id="newVesselSite">
        <option value="">Select Project First</option>
      </select>
    </td>

    <td>
      <input
        type="text"
        id="newVesselName"
        placeholder="Vessel name"
      />
    </td>

    <td>
      <input
        type="text"
        id="newVesselCode"
        placeholder="Required code"
      />
    </td>

    <td>
      <select id="newVesselType">
        <option value="">Select Type</option>
        ${typeOptions}
      </select>
    </td>

    <td>
      <input
        type="number"
        id="newVesselThreshold"
        min="0"
        step="0.001"
        value="0"
      />
    </td>

    <td>
      <select id="newVesselStatus">
        <option value="true">Active</option>
        <option value="false">Inactive</option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveNewVessel()">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  tbody.prepend(row);

  document.querySelector("#newVesselName")?.focus();
}

function populateNewVesselSites() {
  const projectId = Number(
    document.querySelector("#newVesselProject")?.value,
  );

  const siteSelect = document.querySelector("#newVesselSite");

  if (!siteSelect) return;

  if (!projectId) {
    siteSelect.innerHTML =
      `<option value="">Select Project First</option>`;
    return;
  }

  const projectSites = sites
    .filter(
      (s) =>
        Number(s.project_id) === projectId &&
        s.is_active !== false,
    )
    .sort((a, b) =>
      String(a.name).localeCompare(String(b.name)),
    );

  siteSelect.innerHTML =
    `<option value="">Select Site</option>` +
    projectSites
      .map(
        (s) =>
          `<option value="${s.id}">
            ${esc(s.name)} (${esc(s.site_code)})
          </option>`,
      )
      .join("");
}

async function saveNewVessel() {
  try {
    const projectId = Number(
      document.querySelector("#newVesselProject")?.value,
    );

    const siteId = Number(
      document.querySelector("#newVesselSite")?.value,
    );

    const name = document
      .querySelector("#newVesselName")
      ?.value.trim();

    const code = document
      .querySelector("#newVesselCode")
      ?.value.trim();

    const vesselType = document
      .querySelector("#newVesselType")
      ?.value;

    const threshold = Number(
      document.querySelector("#newVesselThreshold")?.value,
    );

    const isActive =
      document.querySelector("#newVesselStatus")?.value === "true";

    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw Error("Please select a project.");
    }

    if (!Number.isInteger(siteId) || siteId <= 0) {
      throw Error("Please select a site.");
    }

    if (!name) {
      throw Error("Vessel name is required.");
    }

    if (!code) {
      throw Error("Vessel code is required.");
    }

    if (!vesselType) {
      throw Error("Please select a vessel type.");
    }

    if (!Number.isFinite(threshold) || threshold < 0) {
      throw Error("Invalid fuel threshold.");
    }

    await api("/api/vessels", {
      method: "POST",
      body: JSON.stringify({
        project_id: projectId,
        site_id: siteId,
        name,
        code,
        vessel_type: vesselType,
        is_active: isActive,
        fuel_threshold_litres: threshold,
      }),
    });

    message("Vessel created successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function editVessel(id) {
  const vessel = vessels.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!vessel) {
    message("Vessel not found.", "error");
    return;
  }

  const tableEl = document.querySelector("#vesselsList table");
  if (!tableEl) return;

  const rows = Array.from(
    tableEl.querySelectorAll("tbody tr"),
  );

  const row = rows.find(
    (r) => r.children[0]?.textContent.trim() === String(id),
  );

  if (!row) return;

  const projectOptions = projects
    .map(
      (p) =>
        `<option
          value="${p.id}"
          ${Number(p.id) === Number(vessel.project_id) ? "selected" : ""}>
          ${esc(p.name)} (${esc(p.code)})
        </option>`,
    )
    .join("");

  const siteOptions = sites
    .filter(
      (s) =>
        Number(s.project_id) === Number(vessel.project_id) &&
        s.is_active !== false,
    )
    .map(
      (s) =>
        `<option
          value="${s.id}"
          ${Number(s.id) === Number(vessel.site_id) ? "selected" : ""}>
          ${esc(s.name)} (${esc(s.site_code)})
        </option>`,
    )
    .join("");

  const typeOptions = vesselTypeNames(vessel.vessel_type)
    .map(
      (type) =>
        `<option
          value="${esc(type)}"
          ${type === vessel.vessel_type ? "selected" : ""}>
          ${esc(type)}
        </option>`,
    )
    .join("");

  row.innerHTML = `
    <td>${vessel.id}</td>

    <td>
      <select
        class="master-inline-input"
        id="editVesselProject_${id}"
        onchange="populateEditVesselSites(${id})">
        ${projectOptions}
      </select>
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editVesselSite_${id}">
        <option value="">Select Site</option>
        ${siteOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editVesselName_${id}"
        value="${esc(vessel.name || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editVesselCode_${id}"
        value="${esc(vessel.code || "")}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editVesselType_${id}">
        <option value="">Select Type</option>
        ${typeOptions}
      </select>
    </td>

    <td>
      <input
        type="number"
        class="master-inline-input"
        id="editVesselThreshold_${id}"
        min="0"
        step="0.001"
        value="${vessel.fuel_threshold_litres ?? 0}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editVesselStatus_${id}">
        <option value="true" ${vessel.is_active ? "selected" : ""}>
          Active
        </option>
        <option value="false" ${!vessel.is_active ? "selected" : ""}>
          Inactive
        </option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveVessel(${id})">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  document
    .querySelector(`#editVesselName_${id}`)
    ?.focus();
}
function populateEditVesselSites(id) {
  const projectId = Number(
    document.querySelector(`#editVesselProject_${id}`)?.value,
  );

  const siteSelect = document.querySelector(
    `#editVesselSite_${id}`,
  );

  if (!siteSelect) return;

  if (!projectId) {
    siteSelect.innerHTML =
      `<option value="">Select Site</option>`;
    return;
  }

  const projectSites = sites
    .filter(
      (s) =>
        Number(s.project_id) === projectId &&
        s.is_active !== false,
    )
    .sort((a, b) =>
      String(a.name).localeCompare(String(b.name)),
    );

  siteSelect.innerHTML =
    `<option value="">Select Site</option>` +
    projectSites
      .map(
        (s) =>
          `<option value="${s.id}">
            ${esc(s.name)} (${esc(s.site_code)})
          </option>`,
      )
      .join("");
}


async function saveVessel(id) {
  try {
    const projectId = Number(
      document.querySelector(`#editVesselProject_${id}`)?.value,
    );

    const siteId = Number(
      document.querySelector(`#editVesselSite_${id}`)?.value,
    );

    const name = document
      .querySelector(`#editVesselName_${id}`)
      ?.value.trim();

    const code = document
      .querySelector(`#editVesselCode_${id}`)
      ?.value.trim();

    const vesselType = document
      .querySelector(`#editVesselType_${id}`)
      ?.value;

    const threshold = Number(
      document.querySelector(`#editVesselThreshold_${id}`)?.value,
    );

    const isActive =
      document
        .querySelector(`#editVesselStatus_${id}`)
        ?.value === "true";

    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw Error("Please select a project.");
    }

    if (!Number.isInteger(siteId) || siteId <= 0) {
      throw Error("Please select a site.");
    }

    if (!name) {
      throw Error("Vessel name is required.");
    }

    if (!code) {
      throw Error("Vessel code is required.");
    }

    if (!vesselType) {
      throw Error("Please select a vessel type.");
    }

    if (!Number.isFinite(threshold) || threshold < 0) {
      throw Error("Invalid fuel threshold.");
    }

    const confirmed = await uiConfirm(
      `Save changes to vessel "${name}"?`,
    );

    if (!confirmed) return;

    await api(`/api/vessels/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        project_id: projectId,
        site_id: siteId,
        name,
        code,
        vessel_type: vesselType,
        is_active: isActive,
        fuel_threshold_litres: threshold,
      }),
    });

    message("Vessel updated successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function toggleVesselActive(id, currentlyActive) {
  const vessel = vessels.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!vessel) {
    message("Vessel not found.", "error");
    return;
  }

  const newStatus = !currentlyActive;

  const confirmed = await uiConfirm(
    `${newStatus ? "Activate" : "Deactivate"} vessel "${vessel.name}"?`,
  );

  if (!confirmed) return;

  try {
        await api(`/api/vessels/${id}`, {
          method: "PATCH",
          body: JSON.stringify({
            project_id: vessel.project_id,
            site_id: vessel.site_id,
            name: vessel.name,
            code: vessel.code,
            vessel_type: vessel.vessel_type,
            is_active: newStatus,
            fuel_threshold_litres:
              Number(vessel.fuel_threshold_litres || 0),
          }),
        });

    message(
      `Vessel "${vessel.name}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success",
    );

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// EQUIPMENT
// ============================================================

function addEquipment() {
  const tableEl = document.querySelector("#equipmentList table");
  if (!tableEl) return;

  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  if (tbody.querySelector(".new-equipment-row")) return;

  const vesselOptions = groupedVesselOptions(
    vessels.filter((v) => v.is_active !== false),
  );

  const row = document.createElement("tr");
  row.className = "new-equipment-row";

  row.innerHTML = `
    <td>New</td>

    <td>
      <select id="newEquipmentVessel" data-vessel-select>
        <option value="">Select Vessel</option>
        ${vesselOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        id="newEquipmentName"
        placeholder="Equipment name"
      />
    </td>

    <td>
      <input
        type="text"
        id="newEquipmentType"
        placeholder="Equipment type"
      />
    </td>

    <td>
      <input
        type="text"
        id="newEquipmentCode"
        placeholder="Equipment code"
      />
    </td>

    <td>
      <select id="newEquipmentStatus">
        <option value="true">Active</option>
        <option value="false">Inactive</option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveNewEquipment()">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  tbody.prepend(row);

  document.querySelector("#newEquipmentName")?.focus();
}


async function saveNewEquipment() {
  try {
    const vesselId = Number(
      document.querySelector("#newEquipmentVessel")?.value,
    );

    const name = document
      .querySelector("#newEquipmentName")
      ?.value.trim();

    const equipmentType = document
      .querySelector("#newEquipmentType")
      ?.value.trim();

    const code = document
      .querySelector("#newEquipmentCode")
      ?.value.trim();

    if (!Number.isInteger(vesselId) || vesselId <= 0) {
      throw Error("Please select a vessel.");
    }

    if (!name) {
      throw Error("Equipment name is required.");
    }

    if (!equipmentType) {
      throw Error("Equipment type is required.");
    }

    if (!code) {
      throw Error("Equipment code is required.");
    }

    await api("/api/equipment", {
      method: "POST",
      body: JSON.stringify({
        vessel_id: vesselId,
        name,
        equipment_type: equipmentType,
        code,
      }),
    });

    message("Equipment created successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function editEquipment(id) {
  const equipmentItem = equipment.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!equipmentItem) {
    message("Equipment not found.", "error");
    return;
  }

  const tableEl = document.querySelector("#equipmentList table");
  if (!tableEl) return;

  const rows = Array.from(
    tableEl.querySelectorAll("tbody tr"),
  );

  const row = rows.find(
    (r) => r.children[0]?.textContent.trim() === String(id),
  );

  if (!row) return;

  const vesselOptions = vessels
    .map(
      (v) =>
        `<option
          value="${v.id}"
          ${Number(v.id) === Number(equipmentItem.vessel_id) ? "selected" : ""}>
          ${esc(v.name)}
        </option>`,
    )
    .join("");

  row.innerHTML = `
    <td>${equipmentItem.id}</td>

    <td>
      <select
        class="master-inline-input"
        data-vessel-select
        id="editEquipmentVessel_${id}">
        ${vesselOptions}
      </select>
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editEquipmentName_${id}"
        value="${esc(equipmentItem.name || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editEquipmentType_${id}"
        value="${esc(equipmentItem.equipment_type || "")}"
      />
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="editEquipmentCode_${id}"
        value="${esc(equipmentItem.code || "")}"
      />
    </td>

    <td>
      <select
        class="master-inline-input"
        id="editEquipmentStatus_${id}">
        <option value="true" ${equipmentItem.is_active ? "selected" : ""}>
          Active
        </option>
        <option value="false" ${!equipmentItem.is_active ? "selected" : ""}>
          Inactive
        </option>
      </select>
    </td>

    <td>
      <button
        class="btn btn-sm btn-success"
        onclick="saveEquipment(${id})">
        Save
      </button>

      <button
        class="btn btn-sm"
        onclick="renderMasters()">
        Cancel
      </button>
    </td>
  `;

  document
    .querySelector(`#editEquipmentName_${id}`)
    ?.focus();
}


async function saveEquipment(id) {
  try {
    const vesselId = Number(
      document.querySelector(`#editEquipmentVessel_${id}`)?.value,
    );

    const name = document
      .querySelector(`#editEquipmentName_${id}`)
      ?.value.trim();

    const equipmentType = document
      .querySelector(`#editEquipmentType_${id}`)
      ?.value.trim();

    const code = document
      .querySelector(`#editEquipmentCode_${id}`)
      ?.value.trim();

    const isActive =
      document
        .querySelector(`#editEquipmentStatus_${id}`)
        ?.value === "true";

    if (!Number.isInteger(vesselId) || vesselId <= 0) {
      throw Error("Please select a vessel.");
    }

    if (!name) {
      throw Error("Equipment name is required.");
    }

    if (!equipmentType) {
      throw Error("Equipment type is required.");
    }

    if (!code) {
      throw Error("Equipment code is required.");
    }

    const confirmed = await uiConfirm(
      `Save changes to equipment "${name}"?`,
    );

    if (!confirmed) return;

    await api(`/api/equipment/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        vessel_id: vesselId,
        name,
        equipment_type: equipmentType,
        code,
        is_active: isActive,
      }),
    });

    message("Equipment updated successfully.", "success");

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}


async function toggleEquipmentActive(id, currentlyActive) {
  const equipmentItem = equipment.find(
    (x) => Number(x.id) === Number(id),
  );

  if (!equipmentItem) {
    message("Equipment not found.", "error");
    return;
  }

  const newStatus = !currentlyActive;

  const confirmed = await uiConfirm(
    `${newStatus ? "Activate" : "Deactivate"} equipment "${equipmentItem.name}"?`,
  );

  if (!confirmed) return;

  try {
    await api(`/api/equipment/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        vessel_id: equipmentItem.vessel_id,
        name: equipmentItem.name,
        equipment_type: equipmentItem.equipment_type,
        code: equipmentItem.code,
        is_active: newStatus,
      }),
    });

    message(
      `Equipment "${equipmentItem.name}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success",
    );

    await loadMaster();
  } catch (e) {
    message(e.message, "error");
  }
}
