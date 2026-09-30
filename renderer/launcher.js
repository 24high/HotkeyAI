"use strict";
/*
 * launcher.js — renderer logic for the launcher window.
 *
 * Talks to the main process only through window.api (see preload.js). Renders
 * the running conversation and streams assistant output incrementally.
 */

const $ = (id) => document.getElementById(id);

const els = {
  conversation: $("conversation"),
  empty: $("empty"),
  input: $("input"),
  sendBtn: $("sendBtn"),
  stopBtn: $("stopBtn"),
  newBtn: $("newBtn"),
  settingsBtn: $("settingsBtn"),
  hideBtn: $("hideBtn"),
  backendPill: $("backendPill"),
  hotkeyPill: $("hotkeyPill"),
  banner: $("banner"),
  rootPath: $("rootPath"),
};

let running = false;
// The DOM node for the in-progress assistant turn.
let turnEl = null;
let bubbleEl = null; // the streaming text bubble within the current turn

// --- Rendering helpers -----------------------------------------------------

function removeEmpty() {
  if (els.empty && els.empty.parentNode) els.empty.remove();
}

function atBottom() {
  const c = els.conversation;
  return c.scrollHeight - c.scrollTop - c.clientHeight < 60;
}

function scrollToBottom(force) {
  const c = els.conversation;
  if (force || atBottom()) c.scrollTop = c.scrollHeight;
}

function addUserMessage(text) {
  removeEmpty();
  const wrap = document.createElement("div");
  wrap.className = "msg user";
  const role = document.createElement("div");
  role.className = "role";
  role.textContent = "You";
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = text;
  wrap.append(role, bubble);
  els.conversation.appendChild(wrap);
  scrollToBottom(true);
}

function startAssistantTurn(backendLabel) {
  removeEmpty();
  turnEl = document.createElement("div");
  turnEl.className = "msg assistant";
  const role = document.createElement("div");
  role.className = "role";
  role.textContent = backendLabel || "Assistant";
  bubbleEl = document.createElement("div");
  bubbleEl.className = "bubble streaming";
  bubbleEl.textContent = "";
  turnEl.append(role, bubbleEl);
  els.conversation.appendChild(turnEl);
  scrollToBottom(true);
}

// Ensure there is a text bubble to append streamed output into. Status/log
// lines may be inserted between text, so a new bubble is created after them.
function ensureBubble() {
  if (!turnEl) startAssistantTurn("Assistant");
  if (!bubbleEl) {
    bubbleEl = document.createElement("div");
    bubbleEl.className = "bubble streaming";
    turnEl.appendChild(bubbleEl);
  }
  return bubbleEl;
}

function appendText(chunk) {
  const wasBottom = atBottom();
  ensureBubble().textContent += chunk;
  scrollToBottom(wasBottom);
}

function appendAux(kind, text) {
  if (!turnEl) startAssistantTurn("Assistant");
  const wasBottom = atBottom();
  const line = document.createElement("div");
  line.className = kind === "status" ? "status-line" : "log-line";
  line.textContent = (kind === "status" ? "› " : "") + text.replace(/\n+$/, "");
  turnEl.appendChild(line);
  // Subsequent text output should start a fresh bubble below this line.
  bubbleEl = null;
  scrollToBottom(wasBottom);
}

function addNotice(level, text) {
  removeEmpty();
  const parent = turnEl || els.conversation;
  const note = document.createElement("div");
  note.className = "notice " + (level === "error" ? "error" : "warn");
  note.textContent = text;
  parent.appendChild(note);
  if (turnEl) bubbleEl = null;
  scrollToBottom(true);
}

function endTurn() {
  if (bubbleEl) bubbleEl.classList.remove("streaming");
  // Any remaining empty streaming bubble (no text produced) gets cleaned up.
  if (turnEl) {
    turnEl.querySelectorAll(".bubble").forEach((b) => {
      b.classList.remove("streaming");
      if (!b.textContent) b.remove();
    });
  }
  turnEl = null;
  bubbleEl = null;
}

function resetConversation() {
  els.conversation.innerHTML = "";
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.id = "empty";
  empty.innerHTML =
    '<div class="empty-glyph">&gt;_</div>' +
    '<p class="empty-title">Ask the AI sysadmin to do something.</p>' +
    '<p class="empty-sub">e.g. “Update all packages”, “Why is my disk full?”, “Open port 8080 in the firewall”.</p>' +
    '<p class="empty-root">Workspace root: <code id="rootPath">' +
    (els.rootPath ? els.rootPath.textContent : "/") +
    "</code></p>";
  els.conversation.appendChild(empty);
  els.empty = empty;
  els.rootPath = document.getElementById("rootPath");
  turnEl = null;
  bubbleEl = null;
}

// --- Run state -------------------------------------------------------------

function setRunning(on) {
  running = on;
  els.sendBtn.classList.toggle("hidden", on);
  els.stopBtn.classList.toggle("hidden", !on);
  els.input.disabled = false; // allow composing the next message while it runs
}

// --- Send ------------------------------------------------------------------

function send() {
  const text = els.input.value.trim();
  if (!text || running) return;
  window.api.sendPrompt(text);
  els.input.value = "";
  autoGrow();
}

function autoGrow() {
  const t = els.input;
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 160) + "px";
}

// --- Events from main ------------------------------------------------------

window.api.onChatEvent((ev) => {
  switch (ev.type) {
    case "user":
      addUserMessage(ev.text);
      break;
    case "turn-start":
      setRunning(true);
      startAssistantTurn(ev.backend);
      break;
    case "text":
      appendText(ev.text);
      break;
    case "status":
      appendAux("status", ev.text);
      break;
    case "log":
      appendAux("log", ev.text);
      break;
    case "notice":
      addNotice(ev.level, ev.text);
      break;
    case "turn-end":
      endTurn();
      setRunning(false);
      break;
    case "reset":
      setRunning(false);
      resetConversation();
      break;
    case "focus":
      els.input.focus();
      els.input.select();
      break;
  }
});

// --- Runtime (hotkey/backend/askpass) --------------------------------------

function applyRuntime(rt) {
  if (!rt) return;
  els.backendPill.textContent = rt.backendLabel || rt.backend || "?";
  if (rt.hotkey) {
    els.hotkeyPill.textContent = "⌨ " + rt.hotkey;
    els.hotkeyPill.classList.toggle("warn", !!rt.usingFallbackHotkey);
    els.hotkeyPill.title = rt.usingFallbackHotkey
      ? `Requested "${rt.requestedHotkey}" was unavailable; using fallback "${rt.hotkey}".`
      : `Active global hotkey: ${rt.hotkey}`;
  } else {
    els.hotkeyPill.textContent = "⌨ none";
    els.hotkeyPill.classList.add("warn");
    els.hotkeyPill.title = "No global hotkey could be registered. Open Settings to choose one.";
  }
  if (els.rootPath) els.rootPath.textContent = rt.workspaceRoot || "/";

  // Warning banner (askpass missing / fallback hotkey / no hotkey).
  const warnings = [];
  if (rt.askpassMissing) {
    warnings.push(
      "No graphical askpass helper found — privileged (sudo) tasks may hang. " +
        "Install one, e.g. <code>sudo apt install ssh-askpass</code> (or ksshaskpass / lxqt-openssh-askpass)."
    );
  }
  if (!rt.hotkey) {
    warnings.push("No global hotkey is registered. Open Settings to pick one.");
  } else if (rt.usingFallbackHotkey) {
    warnings.push(
      `The requested hotkey <code>${rt.requestedHotkey}</code> was unavailable (your window manager may reserve it). ` +
        `Using fallback <code>${rt.hotkey}</code>.`
    );
  }
  if (warnings.length) {
    els.banner.innerHTML = warnings.join("<br>");
    els.banner.classList.remove("hidden");
    els.banner.classList.toggle("error", !rt.hotkey);
  } else {
    els.banner.classList.add("hidden");
  }
}

window.api.onRuntime(applyRuntime);
window.api.getRuntime().then(applyRuntime);

// --- Wiring ----------------------------------------------------------------

els.sendBtn.addEventListener("click", send);
els.stopBtn.addEventListener("click", () => window.api.cancelRun());
els.newBtn.addEventListener("click", () => window.api.newConversation());
els.settingsBtn.addEventListener("click", () => window.api.openSettings());
els.hideBtn.addEventListener("click", () => window.api.hideWindow());

els.input.addEventListener("input", autoGrow);
els.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
  } else if (e.key === "Escape") {
    e.preventDefault();
    window.api.hideWindow();
  }
});

// Global Esc (when focus is not in the textarea) also hides.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.activeElement !== els.input) {
    window.api.hideWindow();
  }
});

// Focus the input whenever the window becomes visible.
window.addEventListener("focus", () => els.input.focus());
els.input.focus();
