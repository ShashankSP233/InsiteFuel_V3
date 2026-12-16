"use strict";
// Users & backup page.

// ============================================================
// USERS
// ============================================================

async function loadUsers() {
  try {
    const rows = await api("/api/users");

    // Store users for inline editing/status changes.
    currentUsers = rows;

    table(
      "usersList",
      ["ID", "Username", "Name", "Role", "Projects", "Status", "Actions"],
      rows.map((x) => [
        x.id,

        esc(x.username),

        esc(x.full_name),

        esc(x.role),

        x.role === "ADMIN"
          ? "All projects"
          : esc((x.project_ids || [])
              .map((id) => projects.find((project) => Number(project.id) === Number(id))?.name)
              .filter(Boolean)
              .join(", ") || "None assigned"),

        `<button
          class="btn btn-sm ${x.is_active ? "btn-success" : "btn-danger"}"
          onclick="toggleUserActive(${x.id}, ${x.is_active})"
        >
          ${x.is_active ? "Active" : "Inactive"}
        </button>`,

        `
          <button
            class="btn btn-sm btn-warn"
            onclick="editUser(${x.id})"
          >
            Edit
          </button>

          <button
            class="btn btn-sm"
            onclick="resetUserPassword(${x.id})"
          >
            Reset Password
          </button>
        `,
      ]),
    );

    const backups = await api("/api/backup");

    table(
      "backupsList",
      ["Filename", "Created", ""],
      backups.map((x) => {
        const filename = x.filename || x;
        return [
          esc(filename),
          esc(x.created_at || ""),
          `<button class="btn btn-sm" type="button" data-filename="${esc(filename)}" onclick="downloadBackup(this.dataset.filename)">Download</button>`,
        ];
      }),
    );

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// ADD USER
// ============================================================

function addUser() {
  const tableEl = document.querySelector("#usersList table");

  if (!tableEl) {
    message("Users table not found.", "error");
    return;
  }

  const tbody = tableEl.querySelector("tbody");

  if (!tbody) {
    message("Users table body not found.", "error");
    return;
  }

  if (tbody.querySelector(".new-user-row")) {
    return;
  }

  const row = document.createElement("tr");

  row.className = "new-user-row";

  row.innerHTML = `
    <td>New</td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="newUserUsername"
        placeholder="Username"
      >
    </td>

    <td>
      <input
        type="text"
        class="master-inline-input"
        id="newUserFullName"
        placeholder="Full name"
      >
    </td>

    <td>
      <select
        class="master-inline-input"
        id="newUserRole"
      >
        <option value="OPERATOR">OPERATOR</option>
        <option value="MANAGER">MANAGER</option>
        <option value="ADMIN">ADMIN</option>
      </select>
    </td>

    <td>
      <select class="master-inline-input" id="newUserProjects" multiple size="3">
        ${projects.map((project) => '<option value="' + project.id + '">' + esc(project.name) + '</option>').join("")}
      </select>
      <small>Ctrl-click to select multiple projects</small>
    </td>

    <td>
      <select
        class="master-inline-input"
        id="newUserStatus"
      >
        <option value="true">Active</option>
        <option value="false">Inactive</option>
      </select>
    </td>

    <td>
      <input
        type="password"
        class="master-inline-input"
        id="newUserPassword"
        placeholder="Initial password"
      >

      <div class="mt8">
        <button
          class="btn btn-sm btn-success"
          onclick="saveNewUser()"
        >
          Save
        </button>

        <button
          class="btn btn-sm"
          onclick="cancelNewUser()"
        >
          Cancel
        </button>
      </div>
    </td>
  `;

  tbody.prepend(row);

  document
    .querySelector("#newUserUsername")
    ?.focus();
}


function cancelNewUser() {
  loadUsers();
}


async function saveNewUser() {
  try {
    const username = document
      .querySelector("#newUserUsername")
      ?.value.trim();

    const fullName = document
      .querySelector("#newUserFullName")
      ?.value.trim();

    const role = document
      .querySelector("#newUserRole")
      ?.value;

    const password = document
      .querySelector("#newUserPassword")
      ?.value;

    const projectIds = Array.from(
      document.querySelector("#newUserProjects")?.selectedOptions || [],
    ).map((option) => Number(option.value));

    const isActive =
      document
        .querySelector("#newUserStatus")
        ?.value === "true";

    if (!username) {
      throw Error("Username is required.");
    }

    if (!fullName) {
      throw Error("Full name is required.");
    }

    if (!["ADMIN", "MANAGER", "OPERATOR"].includes(role)) {
      throw Error("Invalid user role.");
    }

    if (!password) {
      throw Error("Initial password is required.");
    }

    const confirmed = await uiConfirm(
      `Create user "${username}" as ${role}?`
    );

    if (!confirmed) {
      return;
    }

    await api("/api/users", {
      method: "POST",
      body: JSON.stringify({
        username: username,
        password: password,
        role: role,
        full_name: fullName,
        project_ids: role === "ADMIN" ? [] : projectIds,
      }),
    });

    message(
      `User "${username}" created successfully.`,
      "success"
    );

    await loadUsers();

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// EDIT USER - INLINE
// ============================================================

async function editUser(id) {
  try {
    const user = await api(`/api/users/${id}`);

    const tableEl = document.querySelector("#usersList table");

    if (!tableEl) {
      message("Users table not found.", "error");
      return;
    }

    const rows = Array.from(
      tableEl.querySelectorAll("tbody tr")
    );

    const row = rows.find(
      (r) =>
        r.children[0] &&
        r.children[0].textContent.trim() === String(id)
    );

    if (!row) {
      message("User row not found.", "error");
      return;
    }

    row.innerHTML = `
      <td>
        ${user.id}
      </td>

      <td>
        <input
          type="text"
          class="master-inline-input"
          id="editUserUsername_${id}"
          value="${esc(user.username || "")}"
        >
      </td>

      <td>
        <input
          type="text"
          class="master-inline-input"
          id="editUserFullName_${id}"
          value="${esc(user.full_name || "")}"
        >
      </td>

      <td>
        <select
          class="master-inline-input"
          id="editUserRole_${id}"
        >
          <option
            value="OPERATOR"
            ${user.role === "OPERATOR" ? "selected" : ""}
          >
            OPERATOR
          </option>

          <option
            value="MANAGER"
            ${user.role === "MANAGER" ? "selected" : ""}
          >
            MANAGER
          </option>

          <option
            value="ADMIN"
            ${user.role === "ADMIN" ? "selected" : ""}
          >
            ADMIN
          </option>
        </select>
      </td>

      <td>
        <select class="master-inline-input" id="editUserProjects_${id}" multiple size="3">
          ${projects.map((project) => '<option value="' + project.id + '"' + ((user.project_ids || []).map(Number).includes(Number(project.id)) ? " selected" : "") + '>' + esc(project.name) + '</option>').join("")}
        </select>
        <small>${user.role === "ADMIN" ? "Admins can access all projects." : "Ctrl-click to select multiple projects"}</small>
      </td>

      <td>
        <select
          class="master-inline-input"
          id="editUserStatus_${id}"
        >
          <option
            value="true"
            ${user.is_active ? "selected" : ""}
          >
            Active
          </option>

          <option
            value="false"
            ${!user.is_active ? "selected" : ""}
          >
            Inactive
          </option>
        </select>
      </td>

      <td>
        <button
          class="btn btn-sm btn-success"
          onclick="saveUser(${id})"
        >
          Save
        </button>

        <button
          class="btn btn-sm"
          onclick="loadUsers()"
        >
          Cancel
        </button>
      </td>
    `;

    document
      .querySelector(`#editUserUsername_${id}`)
      ?.focus();

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// SAVE USER EDIT
// ============================================================

async function saveUser(id) {
  try {
    const username = document
      .querySelector(`#editUserUsername_${id}`)
      ?.value.trim();

    const fullName = document
      .querySelector(`#editUserFullName_${id}`)
      ?.value.trim();

    const role = document
      .querySelector(`#editUserRole_${id}`)
      ?.value;

    const isActive =
      document
        .querySelector(`#editUserStatus_${id}`)
        ?.value === "true";

    const projectIds = Array.from(
      document.querySelector("#editUserProjects_" + id)?.selectedOptions || [],
    ).map((option) => Number(option.value));

    if (!username) {
      throw Error("Username is required.");
    }

    if (!fullName) {
      throw Error("Full name is required.");
    }

    if (!["ADMIN", "MANAGER", "OPERATOR"].includes(role)) {
      throw Error("Invalid user role.");
    }

    if (
      me &&
      Number(id) === Number(me.id) &&
      !isActive
    ) {
      throw Error("You cannot deactivate your own account.");
    }

    const confirmed = await uiConfirm(
      `Save changes to user "${username}"?`
    );

    if (!confirmed) {
      return;
    }

    await api(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        username: username,
        role: role,
        full_name: fullName,
        is_active: isActive,
        project_ids: role === "ADMIN" ? [] : projectIds,
      }),
    });

    message(
      `User "${username}" updated successfully.`,
      "success"
    );

    await loadUsers();

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// STATUS TOGGLE
// ============================================================

async function toggleUserActive(id, currentlyActive) {
  try {
    const user = await api(`/api/users/${id}`);

    const newStatus = !currentlyActive;

    if (
      me &&
      Number(id) === Number(me.id) &&
      !newStatus
    ) {
      throw Error("You cannot deactivate your own account.");
    }

    const confirmed = await uiConfirm(
      `${newStatus ? "Activate" : "Deactivate"} user "${user.username}"?`
    );

    if (!confirmed) {
      return;
    }

    await api(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        username: user.username,
        role: user.role,
        full_name: user.full_name,
        is_active: newStatus,
      }),
    });

    message(
      `User "${user.username}" is now ${
        newStatus ? "Active" : "Inactive"
      }.`,
      "success"
    );

    await loadUsers();

  } catch (e) {
    message(e.message, "error");
  }
}


// ============================================================
// RESET PASSWORD
// ============================================================

async function resetUserPassword(id) {
  try {
    const user = await api(`/api/users/${id}`);

    const newPassword = await uiPrompt(
      `Enter new password for "${user.username}":`
    );

    if (newPassword === null) {
      return;
    }

    if (!newPassword) {
      throw Error("New password is required.");
    }

    const confirmed = await uiConfirm(
      `Reset password for "${user.username}"?`
    );

    if (!confirmed) {
      return;
    }

    await api(`/api/users/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify({
        new_password: newPassword,
      }),
    });

    message(
      `Password for "${user.username}" was reset successfully.`,
      "success"
    );

  } catch (e) {
    message(e.message, "error");
  }
}
async function createBackup() {
  try {
    const r = await api("/api/backup", { method: "POST" });
    message(r.message, "success");
    await loadUsers();
  } catch (e) {
    message(e.message, "error");
  }
}
async function downloadBackup(filename) {
  try {
    const r = await fetch(`/api/backup/${encodeURIComponent(filename)}/download`, {
      headers: { Authorization: `Bearer ${token()}` },
    });
    if (!r.ok) throw Error("Download failed. Refresh the list and try again.");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await r.blob());
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    message(e.message, "error");
  }
}
