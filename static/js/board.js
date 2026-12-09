(function () {
  "use strict";

  const statuses = ["BACKLOG", "OPEN", "WAIT", "IN PROGRESS", "REVIEW", "DONE"];
  const transitions = { "BACKLOG": ["OPEN", "ARCHIVE"], "OPEN": ["BACKLOG"], "WAIT": ["ARCHIVE"], "IN PROGRESS": ["BACKLOG"], "REVIEW": ["OPEN", "BACKLOG", "DONE"], "DONE": ["ARCHIVE"] };
  let tasks = [];
  let editing = null;
  let removedAttachments = [];
  const $ = (selector) => document.querySelector(selector);

  function apiError(response) {
    return response.text().then((text) => {
      let detail = "Request failed";
      try {
        const body = JSON.parse(text);
        detail = body.detail;
      } catch (error) {
        detail = text || detail;
      }
      const error = new Error(typeof detail === "string" ? detail : "Validation failed");
      error.detail = detail;
      throw error;
    });
  }

  function clearErrors() {
    document.querySelectorAll(".field-error").forEach((element) => { element.textContent = ""; });
  }

  function showErrors(detail, notify = true) {
    clearErrors();
    if (detail && typeof detail === "object" && !Array.isArray(detail)) {
      Object.keys(detail).forEach((key) => {
        const error = document.querySelector(`[data-error="${key}"]`);
        if (error) error.textContent = detail[key];
      });
    }
    if (notify) window.showToast("Please check the form", { type: "error" });
  }

  function receiveTasks(snapshot) {
    if (document.querySelector(".dragging")) {
      pendingSnapshot = snapshot;
      return;
    }
    tasks = snapshot;
    render(false);
  }

  let pendingSnapshot = null;

  function render(refresh = true) {
    if (refresh && $("#board") && window.boardLive) {
      pendingSnapshot = null;
      window.boardLive.refresh(receiveTasks);
    }
    statuses.forEach((status) => {
      const list = document.querySelector(`.task-list[data-status="${status}"]`);
      if (!list) return;
      list.replaceChildren();
      const columnTasks = tasks.filter((task) => task.status === status);
      const count = document.querySelector(`.board-column[data-status="${status}"] .column-count`);
      if (count) count.textContent = columnTasks.length;
      columnTasks.forEach((task) => {
        const card = document.createElement("article");
        card.className = `task-card status-${task.status.toLowerCase().replaceAll(" ", "-")}${task.is_error ? " is-error" : ""}`;
        card.draggable = true;
        card.dataset.taskId = task.task_id;
        const bar = document.createElement("div");
        bar.className = "task-card-bar";
        const id = document.createElement("p");
        id.className = "task-id";
        id.textContent = task.task_id;
        const title = document.createElement("p");
        title.className = "task-title";
        title.textContent = task.title;
        card.append(bar, id, title);
        if (task.status === "IN PROGRESS") {
          const extra = document.createElement("div");
          extra.className = "task-extra-status";
          if (["Init", "Agent"].includes(task.phase)) extra.dataset.phase = task.phase;
          extra.append(document.createElement("span"), document.createTextNode(
            ["Init", "Agent"].includes(task.phase) ? task.phase : "In progress"));
          card.append(extra);
        }
        card.addEventListener("click", (event) => {
          if (event.ctrlKey || event.metaKey) {
            window.open(`/tasks/${encodeURIComponent(task.task_id)}`, "_blank");
          } else {
            openForm(task);
          }
        });
        card.addEventListener("dragstart", () => { card.classList.add("dragging"); });
        card.addEventListener("dragend", () => {
          card.classList.remove("dragging");
          if (pendingSnapshot) {
            const snapshot = pendingSnapshot;
            pendingSnapshot = null;
            receiveTasks(snapshot);
          }
        });
        list.append(card);
        if (title.scrollHeight > title.clientHeight) {
          title.title = task.title;
        }
      });
    });
  }

  function resetFileUploads() {
    const list = $("#file-upload-list");
    if (!list) return;
    list.replaceChildren();
    addFileUpload();
  }

  function addFileUpload() {
    const list = $("#file-upload-list");
    if (!list) return;
    const row = document.createElement("div");
    row.className = "file-upload-row";
    const input = document.createElement("input");
    input.className = "task-file-input";
    input.type = "file";
    const remove = document.createElement("button");
    remove.className = "file-upload-remove";
    remove.type = "button";
    remove.textContent = "Remove";
    input.addEventListener("change", updateFileUploadButtons);
    remove.addEventListener("click", () => {
      row.remove();
      updateFileUploadButtons();
    });
    const name = document.createElement("span");
    name.className = "file-upload-name";
    name.hidden = true;
    row.append(input, name, remove);
    list.append(row);
    remove.hidden = true;
  }

  function updateFileUploadButtons() {
    const list = $("#file-upload-list");
    if (!list) return;
    let emptyRow;
    Array.from(list.children).forEach((row) => {
      const input = row.querySelector(".task-file-input");
      const hasFile = input.files.length > 0;
      input.hidden = hasFile;
      row.classList.toggle("file-upload-selected", hasFile);
      const name = row.querySelector(".file-upload-name");
      name.textContent = hasFile ? input.files[0].name : "";
      name.hidden = !hasFile;
      row.querySelector(".file-upload-remove").hidden = !hasFile;
      if (!hasFile) {
        if (emptyRow) row.remove();
        else emptyRow = row;
      }
    });
    if (emptyRow) list.append(emptyRow);
    else addFileUpload();
  }

  function getSelectedFiles() {
    return Array.from(document.querySelectorAll(".task-file-input"))
      .map((input) => input.files[0])
      .filter(Boolean);
  }

  function renderTaskActions() {
    const deleteButton = $("#delete-task");
    if (deleteButton) deleteButton.hidden = !editing || !["BACKLOG", "ARCHIVE"].includes(editing.status);
    const stopButton = $("#stop-task");
    if (stopButton) stopButton.hidden = !editing || editing.status !== "IN PROGRESS";
    const archiveButton = $("#archive-task");
    if (archiveButton) archiveButton.hidden = !editing || !["WAIT", "DONE"].includes(editing.status);
    const doneButton = $("#done-task");
    if (doneButton) doneButton.hidden = !editing || editing.status !== "REVIEW";
  }

  function renderTaskStatus() {
    const control = $("#task-status");
    const wrapper = $("#status-control");
    if (!control || !wrapper) return;
    wrapper.hidden = !editing;
    control.dataset.value = editing ? editing.status : "";
    if (!editing) return;
    const currentStatus = editing.status;
    [...statuses, "ARCHIVE"].forEach((statusValue) => {
      let button = control.querySelector(`[data-status="${statusValue}"]`);
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "button task-status-button";
        button.dataset.status = statusValue;
        button.textContent = statusValue;
        button.addEventListener("click", () => changeTaskStatus(statusValue, button));
        control.append(button);
      }
      const active = statusValue === currentStatus;
      const available = (transitions[currentStatus] || []).includes(statusValue);
      button.disabled = window.openTaskStatus === "ARCHIVE" || active || !available;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
      button.title = active ? `Current status: ${currentStatus}` : available ? `Move task to ${statusValue}` : `Transition from ${currentStatus} to ${statusValue} is not allowed`;
    });
  }

  function openForm(task, generatedTaskId = "") {
    const form = $("#task-form");
    if (!form) return;
    const mode = $("#task-mode");
    const key = $("#task-key");
    const dialogTitle = $("#task-dialog-title");
    const taskId = $("#task-id");
    const title = $("#task-title");
    const description = $("#task-description");
    const status = $("#task-status");
    const statusControl = $("#status-control");
    const modal = $("#task-modal");
    if (!mode || !key || !dialogTitle || !taskId || !title || !description || !status || !statusControl || !modal) return;
    editing = task || null;
    removedAttachments = [];
    clearErrors();
    mode.value = task ? "edit" : "create";
    key.value = task ? task.task_id : "";
    dialogTitle.textContent = task ? `${task.task_id}` : "New task";
    taskId.readOnly = Boolean(task);
    const draft = !task && window.taskDraft ? window.taskDraft.read() : { task_id: null, title: "", description: "" };
    taskId.value = task ? task.task_id : (draft.task_id ?? generatedTaskId);
    title.value = task ? task.title : draft.title;
    description.value = task ? task.description : draft.description;
    renderTaskStatus();
    const archiveMode = window.openTaskStatus === "ARCHIVE";
    if (archiveMode) {
      document.querySelectorAll("#task-form input, #task-form textarea, #task-form select").forEach((field) => { field.disabled = true; });
      $("#file-upload-list")?.remove();
    }
    renderTaskActions();
    const cancel = $("#cancel-task");
    if (cancel) cancel.hidden = !$("#board");
    if (!archiveMode) resetFileUploads();
    renderAttachments(task ? task.attachments : []);
    if (archiveMode) {
      document.querySelectorAll("#attachment-list button").forEach((button) => { button.disabled = true; });
    }
    modal.hidden = false;
    if (!task) saveDraft();
    if (window.taskChat) window.taskChat.open(task, (nextStatus) => {
      if (!editing || editing.status === nextStatus) return;
      editing.status = nextStatus;
      renderTaskStatus();
      renderTaskActions();
    }, () => { render(); });
    title.focus();
  }

  function renderAttachments(attachments) {
    const list = $("#attachment-list");
    list.replaceChildren();
    (attachments || []).forEach((attachment) => {
      const row = document.createElement("div");
      row.className = "attachment-row";
      const name = document.createElement("span");
      name.textContent = attachment.original_name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        removedAttachments.push(attachment.id);
        row.remove();
      });
      row.append(name, remove);
      list.append(row);
    });
  }

  function saveDraft() {
    if (!editing && !$("#task-modal").hidden && window.taskDraft) {
      window.taskDraft.write($("#task-title").value, $("#task-description").value, $("#task-id").value);
    }
  }

  function closeForm() {
    if (window.taskChat) window.taskChat.close();
    $("#task-modal").hidden = true;
    editing = null;
  }

  function requestCloseForm() {
    if ($("#task-form")?.dataset.spinnerActive !== "true") closeForm();
  }

  async function changeTaskStatus(destination, button) {
    if (!editing || editing.status === destination || !(transitions[editing.status] || []).includes(destination) || button.disabled) return;
    if (window.spinner && !window.spinner.start(button)) return;
    const taskId = editing.task_id;
    let moved = false;
    try {
      const position = tasks.filter((task) => task.status === destination).length;
      const response = await fetch(`/api/board/tasks/${encodeURIComponent(taskId)}/move`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: destination, position })
      });
      if (!response.ok) return await apiError(response);
      tasks = (await response.json()).tasks;
      if (destination === "ARCHIVE") {
        closeForm();
        if (window.openTaskId) {
          window.location.href = "/archive";
          return;
        }
      } else {
        editing = tasks.find((task) => task.task_id === taskId) || { ...editing, status: destination };
        moved = true;
      }
      render();
      window.showToast(destination === "ARCHIVE" ? "Task archived" : `Task moved to ${destination}`);
    } catch (error) {
      if (error.detail && typeof error.detail === "object") showErrors(error.detail, !error.reported);
      else if (!error.reported) window.showToast(error.message || "Unable to move task", { type: "error" });
    } finally {
      if (window.spinner) window.spinner.stop(button);
      renderTaskStatus();
      renderTaskActions();
      if (moved && window.taskChat?.refresh) window.taskChat.refresh();
    }
  }

  async function reviewTask(destination, button) {
    if (!editing || editing.status !== "REVIEW" || button.disabled) return;
    if (window.spinner && !window.spinner.start(button)) return;
    const taskId = editing.task_id;
    try {
      const response = await fetch(`/api/board/tasks/${encodeURIComponent(taskId)}/move`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: destination, position: 0 })
      });
      if (!response.ok) return await apiError(response);
      tasks = (await response.json()).tasks;
      render();
      if (window.openTaskId) {
        openForm(tasks.find((task) => task.task_id === taskId));
      } else {
        closeForm();
      }
      window.showToast(`Task moved to ${destination}`);
    } catch (error) { if (!error.reported) window.showToast(error.message || "Unable to move task", { type: "error" }); }
    finally {
      if (window.spinner) window.spinner.stop(button);
      renderTaskStatus();
    }
  }

  async function archiveTask() {
    if (!editing || !["WAIT", "DONE"].includes(editing.status)) return;
    const button = $("#archive-task");
    if (button.disabled) return;
    if (window.spinner && !window.spinner.start(button)) return;
    try {
      const response = await fetch(`/api/board/tasks/${encodeURIComponent(editing.task_id)}/move`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ARCHIVE", position: 0 })
      });
      if (!response.ok) return await apiError(response);
      closeForm();
      if (window.openTaskId) {
        window.location.href = "/archive";
        return;
      }
      tasks = (await response.json()).tasks;
      render();
      window.showToast("Task archived");
    } catch (error) { if (!error.reported) window.showToast(error.message || "Unable to archive task", { type: "error" }); }
    finally { if (window.spinner) window.spinner.stop(button); }
  }

  async function deleteTask() {
    const button = $("#delete-task");
    if (!editing || !["BACKLOG", "ARCHIVE"].includes(editing.status) || button.disabled) return;
    if (!window.confirm("Delete this task and its files?")) return;
    if (window.spinner && !window.spinner.start(button)) return;
    const taskId = editing.task_id;
    const archive = editing.status === "ARCHIVE";
    try {
      const response = await fetch(`/api/${archive ? "archive" : "board"}/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
      if (!response.ok) return await apiError(response);
      if (window.openTaskId) {
        window.location.href = archive ? "/archive" : "/";
        return;
      }
      tasks = tasks.filter((task) => task.task_id !== taskId);
      render();
      closeForm();
      window.showToast("Task deleted");
    } catch (error) { if (!error.reported) window.showToast(error.message || "Unable to delete task", { type: "error" }); }
    finally { if (window.spinner) window.spinner.stop(button); }
  }

  async function load() {
    try {
      const response = await fetch(window.openTaskStatus === "ARCHIVE"
        ? `/api/archive/tasks/${encodeURIComponent(window.openTaskId)}`
        : "/api/board/tasks");
      if (!response.ok) return await apiError(response);
      if (window.openTaskStatus === "ARCHIVE") {
        openForm(await response.json());
        return;
      }
      tasks = (await response.json()).tasks;
      render();
      if (window.openTaskId) {
        const task = tasks.find((item) => item.task_id === window.openTaskId);
        if (task) openForm(task);
      }
    } catch (error) { if (!error.reported) window.showToast(error.message || "Unable to load tasks", { type: "error" }); }
  }

  async function save(event, stop = false) {
    event.preventDefault();
    if (stop && (!editing || editing.status !== "IN PROGRESS")) return;
    const editedId = editing ? editing.task_id : null;
    const button = $(stop ? "#stop-task" : "#save-task");
    if (!button || button.disabled) return;
    if (window.spinner && !window.spinner.start(button)) return;
    try {
      const selectedFiles = getSelectedFiles();
      const taskId = $("#task-id");
      const title = $("#task-title");
      const description = $("#task-description");
      if (!taskId || !title || !description) return;
      if (!editing && !/^[A-Za-z0-9_-]+$/.test(taskId.value.trim())) {
        showErrors({ task_id: taskId.value.trim() ? "Task ID may contain only letters A-Z, numbers, hyphens and underscores" : "Task ID is required" });
        return;
      }
      clearErrors();
      const url = editing ? `/api/board/tasks/${encodeURIComponent(editing.task_id)}` : "/api/board/tasks";
      let request;
      if (selectedFiles.length) {
        const data = new FormData();
        data.append("task_id", $("#task-id").value);
        data.append("title", $("#task-title").value);
        data.append("description", $("#task-description").value);
        if (editing) {
          data.append("status", stop ? "BACKLOG" : editing.status);
          data.append("remove_attachment_ids", JSON.stringify(removedAttachments));
        }
        selectedFiles.forEach((file) => data.append("files", file));
        request = { method: editing ? "PUT" : "POST", body: data };
      } else {
        const payload = { title: $("#task-title").value, description: $("#task-description").value };
        if (editing) {
          payload.status = stop ? "BACKLOG" : editing.status;
          payload.remove_attachment_ids = removedAttachments;
        } else {
          payload.task_id = $("#task-id").value;
        }
        request = { method: editing ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) };
      }
      const response = await fetch(url, request);
      if (!response.ok) return await apiError(response);
      if (!editing && window.taskDraft) window.taskDraft.clear();
      if (!editedId) closeForm();
      await load();
      if (editedId && !window.openTaskId) {
        const task = tasks.find(task => task.task_id === editedId);
        if (task) openForm(task);
      }
      window.showToast(stop ? "Task stopped" : "Task saved");
    } catch (error) {
      if (error.detail) showErrors(error.detail, !error.reported); else if (!error.reported) window.showToast(error.message || "Unable to save task", { type: "error" });
    } finally {
      if (window.spinner) window.spinner.stop(button);
      renderTaskStatus();
    }
  }

  async function move(task, list) {
    const destination = list.dataset.status;
    if (destination !== task.status && !(transitions[task.status] || []).includes(destination)) {
      window.showToast(`Cannot move from ${task.status} to ${destination}`, { type: "error" });
      render();
      return;
    }
    const position = Array.from(list.querySelectorAll(".task-card")).findIndex((card) => card.dataset.taskId === task.task_id);
    try {
      const response = await fetch(`/api/board/tasks/${encodeURIComponent(task.task_id)}/move`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: destination, position: Math.max(0, position) }) });
      if (!response.ok) return await apiError(response);
      tasks = (await response.json()).tasks;
      render();
    } catch (error) { if (!error.reported) window.showToast(error.message || "Unable to move task", { type: "error" }); render(); }
  }

  function getDragAfterElement(container, y) {
    const cards = [...container.querySelectorAll(".task-card:not(.dragging)")];
    return cards.reduce((closest, card) => {
      const box = card.getBoundingClientRect();
      const offset = y - box.top - box.height / 2;
      return offset < 0 && offset > closest.offset ? { offset, element: card } : closest;
    }, { offset: Number.NEGATIVE_INFINITY }).element;
  }

  function setupDrop() {
    document.querySelectorAll(".task-list").forEach((list) => {
      list.addEventListener("dragover", (event) => { event.preventDefault(); });
      list.addEventListener("drop", (event) => {
        event.preventDefault();
        const dragging = document.querySelector(".dragging");
        const taskId = dragging?.dataset.taskId;
        const task = tasks.find((item) => item.task_id === taskId);
        if (!task) return;
        const afterElement = getDragAfterElement(list, event.clientY);
        if (afterElement) {
          list.insertBefore(dragging, afterElement);
        } else {
          list.append(dragging);
        }
        move(task, list);
      });
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    const form = $("#task-form");
    if (!form) return;
    ["#task-id", "#task-title", "#task-description"].forEach((selector) => {
      $(selector)?.addEventListener("input", saveDraft);
    });
    $("#new-task-button")?.addEventListener("click", async () => {
      if (form.dataset.spinnerActive === "true") return;
      if (typeof window.taskDraft?.read().task_id === "string") {
        openForm(null);
        return;
      }
      try {
        const response = await fetch("/api/board/tasks/next-id");
        if (!response.ok) return await apiError(response);
        const data = await response.json();
        if (form.dataset.spinnerActive === "true") return;
        openForm(null, data.task_id);
      } catch (error) { if (!error.reported) window.showToast(error.message || "Unable to generate task ID", { type: "error" }); }
    });
    $("#close-task")?.addEventListener("click", requestCloseForm);
    $("#cancel-task")?.addEventListener("click", requestCloseForm);
    document.addEventListener("keydown", (event) => {
      const modal = $("#task-modal");
      if (event.key === "Escape" && $("#board") && modal && !modal.hidden) {
        event.preventDefault();
        requestCloseForm();
      }
    });
    $("#archive-task")?.addEventListener("click", archiveTask);
    $("#delete-task")?.addEventListener("click", deleteTask);
    $("#done-task")?.addEventListener("click", (event) => reviewTask("DONE", event.currentTarget));
    $("#task-modal")?.addEventListener("click", (event) => { if (event.target.id === "task-modal" && $("#board")) requestCloseForm(); });
    $("#stop-task")?.addEventListener("click", (event) => {
      if (form.reportValidity()) save(event, true);
    });
    form.addEventListener("submit", save);
    setupDrop();
    load().finally(() => {
      if ($("#board") && window.boardLive) window.boardLive.refresh(receiveTasks);
    });
  });
})();
