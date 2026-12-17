(function () {
  "use strict";
  let current = null;
  let timer = null;
  let controller = null;
  let generation = 0;
  let lastContent = "";
  let lastAgentContent = null;
  let failed = false;
  let pendingData = null;
  let initialScrollPending = false;
  let panel, messages, composer, input, button, clearButton, exportButton;

  function spinnerActive() {
    return document.querySelector("#task-form")?.dataset.spinnerActive === "true";
  }

  function applyPending() {
    if (pendingData && !spinnerActive() && current) {
      const data = pendingData;
      pendingData = null;
      render(data);
    }
  }

  function resizeComment() {
    if (!input.clientWidth) {
      input.style.height = "";
      input.style.overflowY = "";
      return;
    }
    const style = getComputedStyle(input);
    const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    const maximum = parseFloat(style.maxHeight);
    input.style.overflowY = "hidden";
    input.style.height = "auto";
    const height = input.scrollHeight + border;
    input.style.height = `${Math.min(height, maximum)}px`;
    input.style.overflowY = height > maximum ? "auto" : "hidden";
  }

  function setup() {
    if (panel) return;
    const form = document.querySelector("#task-form");
    if (!form) return;
    panel = document.createElement("aside");
    panel.id = "task-chat";
    panel.className = "task-chat";
    panel.setAttribute("aria-label", "Task comments");
    panel.hidden = true;
    panel.innerHTML = '<div id="chat-messages" class="chat-messages" role="log" aria-label="Conversation" aria-live="polite"></div><div id="chat-composer" class="chat-composer"><label for="chat-comment">User comment</label><textarea id="chat-comment" rows="2" placeholder="user comment" maxlength="32000"></textarea><p class="field-error" id="chat-error" role="alert"></p><div class="form-actions"><button class="button" id="clear-context" type="button" hidden title="Start a new agent session on the next run; keep files and chat history">Clear context</button><button class="button" id="send-comment" type="button">Send comment</button></div></div>';
    const actions = panel.querySelector(".form-actions");
    actions.classList.add("chat-actions");
    exportButton = document.createElement("button");
    exportButton.type = "button";
    exportButton.id = "export-chat";
    exportButton.className = "button";
    exportButton.textContent = "Export HTML";
    exportButton.title = "Download the task conversation as an HTML file";
    exportButton.addEventListener("click", exportChat);
    actions.prepend(exportButton);
    panel.append(actions);
    form.append(panel);
    messages = panel.querySelector("#chat-messages");
    composer = panel.querySelector("#chat-composer");
    input = panel.querySelector("#chat-comment");
    button = panel.querySelector("#send-comment");
    clearButton = panel.querySelector("#clear-context");
    clearButton.addEventListener("click", clearContext);
    input.addEventListener("input", resizeComment);
    let previousWidth = 0;
    new ResizeObserver(() => {
      const width = input.clientWidth;
      if (width && width !== previousWidth) {
        previousWidth = width;
        resizeComment();
      }
    }).observe(input);
    button.addEventListener("click", send);
  }

  function render(data) {
    if (spinnerActive()) {
      pendingData = data;
      return;
    }
    current.status = data.status;
    current.messages = data.messages;
    exportButton.disabled = !data.messages.length;
    const content = JSON.stringify(data.messages);
    const agentContent = JSON.stringify(data.messages.filter(message => message.role === "agent"));
    const agentUpdated = lastAgentContent !== null && agentContent !== lastAgentContent && data.messages.some(message => message.role === "agent");
    lastAgentContent = agentContent;
    if (content !== lastContent) {
      const scrollTop = messages.scrollTop;
      messages.replaceChildren();
      data.messages.forEach((message) => {
        const node = document.createElement("article");
        node.className = `chat-message ${message.role === "user" ? "chat-user" : "chat-agent"}`;
        const body = document.createElement("div");
        body.className = "chat-message-body";
        const rendered = message.role !== "system" && window.safeMarkdown ? window.safeMarkdown.render(message.text || "") : null;
        if (message.role === "system") {
          body.textContent = message.text || "";
          body.style.whiteSpace = "pre-wrap";
        } else if (rendered === null) {
          body.textContent = message.text || "";
          window.showToast("Markdown renderer unavailable", { type: "error" });
        } else {
          body.append(rendered);
        }
        const actions = document.createElement("div");
        actions.className = "chat-message-actions";
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "chat-copy-button";
        copy.title = "Copy Markdown";
        copy.setAttribute("aria-label", "Copy message as Markdown");
        copy.textContent = "⧉";
        copy.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(message.text || "");
            window.showToast("Message copied");
          } catch (error) {
            window.showToast("Unable to copy message", { type: "error" });
          }
        });
        const time = document.createElement("time");
        time.className = "chat-message-time";
        time.textContent = message.updated_at || "";
        actions.append(copy, time);
        node.append(body, actions);
        messages.append(node);
      });
      lastContent = content;
      messages.scrollTop = scrollTop;
    }
    composer.hidden = !["BACKLOG", "REVIEW", "WAIT"].includes(data.status);
    button.hidden = composer.hidden;
    clearButton.hidden = composer.hidden || data.can_clear_context !== true;
    panel.hidden = !data.messages.length && composer.hidden;
    document.querySelector(".task-dialog").classList.toggle("has-chat", !panel.hidden);
    document.querySelector(".task-page-editor")?.classList.toggle("has-chat", !panel.hidden);
    current.onStatus(data.status);
    if (initialScrollPending || agentUpdated) messages.scrollTop = messages.scrollHeight;
    initialScrollPending = false;
  }

  async function readResponse(response) {
    let data;
    try { data = await response.json(); } catch (error) {
      if (!response.ok) { window.showToast("Unable to update comments", { type: "error" }); return null; }
      throw error;
    }
    if (!response.ok) {
      const detail = data && data.detail;
      if (detail && typeof detail === "object") {
        const message = detail.comment || detail.comments;
        if (message) panel.querySelector("#chat-error").textContent = String(message);
      }
      window.showToast(typeof detail === "string" ? detail : "Unable to update comments", { type: "error" });
      return null;
    }
    return data;
  }

  async function poll(token) {
    if (!current || token !== generation) return;
    controller = new AbortController();
    try {
      const response = await fetch(`/api/board/tasks/${encodeURIComponent(current.id)}/chat`, { signal: controller.signal });
      if (token !== generation) return;
      if (!response.ok && failed) return;
      const data = await readResponse(response);
      if (token !== generation) return;
      failed = !data;
      if (data) render(data);
    } catch (error) {
      if (token === generation && error.name !== "AbortError" && !failed) {
        failed = true;
        if (!error.reported) window.showToast("Unable to load comments; retrying", { type: "error" });
      }
    } finally {
      if (token === generation && current) timer = setTimeout(() => poll(token), 500);
    }
  }

  async function send() {
    const form = document.querySelector("#task-form");
    if (!current || composer.hidden || button.disabled || form.dataset.spinnerActive === "true") return;
    const comment = input.value.trim();
    if (!comment) {
      panel.querySelector("#chat-error").textContent = "Enter a comment";
      input.focus();
      return;
    }
    panel.querySelector("#chat-error").textContent = "";
    if (window.spinner && !window.spinner.start(button)) return;
    clearTimeout(timer);
    controller?.abort();
    const token = ++generation;
    try {
      const response = await fetch(`/api/board/tasks/${encodeURIComponent(current.id)}/chat`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ comment })
      });
      const data = await readResponse(response);
      if (data && token === generation) {
        input.value = "";
        resizeComment();
        render(data);
        current.onSent();
        window.showToast("Comment sent");
      }
    } catch (error) {
      const detail = error.detail;
      if (detail && typeof detail === "object" && (detail.comment || detail.comments)) {
        panel.querySelector("#chat-error").textContent = String(detail.comment || detail.comments);
      }
      if (!error.reported) window.showToast("Unable to send comment", { type: "error" });
    } finally {
      if (window.spinner) window.spinner.stop(button);
      applyPending();
      if (current && token === generation) poll(token);
    }
  }

  async function clearContext() {
    if (!current || clearButton.hidden || clearButton.disabled || spinnerActive()) return;
    if (window.spinner && !window.spinner.start(clearButton)) return;
    const label = clearButton.querySelector(".spinner + span");
    if (label) label.textContent = "Clearing…";
    clearTimeout(timer);
    controller?.abort();
    pendingData = null;
    const token = ++generation;
    try {
      const response = await fetch(`/api/board/tasks/${encodeURIComponent(current.id)}/clear-context`, { method: "POST" });
      const data = await readResponse(response);
      if (data && token === generation) {
        render(data);
        window.showToast("Context cleared. The next run will start a new session.");
      }
    } catch (error) {
      if (!error.reported) window.showToast("Unable to clear agent context", { type: "error" });
    } finally {
      if (window.spinner) window.spinner.stop(clearButton);
      applyPending();
      if (current && token === generation) poll(token);
    }
  }

  function exportChat() {
    if (!current || exportButton.disabled || spinnerActive() || !current.messages.length) return;
    try {
      window.taskChatExport.download(current);
    } catch (error) {
      window.showToast("Unable to export chat", { type: "error" });
    }
  }

  function refresh() {
    if (!current) return;
    clearTimeout(timer);
    controller?.abort();
    pendingData = null;
    poll(++generation);
  }

  function close() {
    generation++;
    clearTimeout(timer);
    controller?.abort();
    current = null;
    initialScrollPending = false;
    if (panel) panel.hidden = true;
    document.querySelector(".task-dialog")?.classList.remove("has-chat");
    document.querySelector(".task-page-editor")?.classList.remove("has-chat");
  }

  window.taskChat = {
    open(task, onStatus, onSent) {
      const comment = task && current?.id === task.task_id ? input.value : "";
      close();
      setup();
      if (!task || !panel) return;
      current = { id: task.task_id, title: task.title, status: task.status, messages: [], onStatus, onSent };
      input.value = comment;
      resizeComment();
      panel.querySelector("#chat-error").textContent = "";
      messages.replaceChildren();
      lastContent = "";
      failed = false;
      render({ status: task.status, messages: [] });
      lastAgentContent = null;
      initialScrollPending = true;
      poll(generation);
    },
    refresh,
    close
  };
  window.addEventListener("pagehide", () => { clearTimeout(timer); controller?.abort(); generation++; });
  window.addEventListener("pageshow", (event) => { if (event.persisted && current) poll(generation); });
})();
