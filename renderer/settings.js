"use strict";
/*
 * settings.js (renderer) — the Settings window.
 *
 * Loads current settings + backend metadata from main, lets the user edit
 * them, validates the hotkey with Electron before saving, and persists.
 */

const $ = (id) => document.getElementById(id);

const els = {
  backendChoices: $("backendChoices"),
  backendNote: $("backendNote"),
  captureBtn: $("captureBtn"),
  hotkeyValue: $("hotkeyValue"),
  hotkeyDefaultBtn: $("hotkeyDefaultBtn"),
  hotkeyStatus: $("hotkeyStatus"),
  binaryRows: $("binaryRows"),
  systemPrompt: $("systemPrompt"),
  promptDefaultBtn: $("promptDefaultBtn"),
  rootPath: $("rootPath"),
  askpassInfo: $("askpassInfo"),
  saveBtn: $("saveBtn"),
  closeBtn: $("closeBtn"),
  saveStatus: $("saveStatus"),
};

// Working copy of settings being edited.
let state = null;
let backendsMeta = [];
let defaults = { systemPrompt: "" };
let capturing = false;

// --- Load ------------------------------------------------------------------

async function load() {
  const data = await window.api.getSettings();
  state = JSON.parse(JSON.stringify(data.settings));
  backendsMeta = data.backends;
  defaults = data.defaults;

  renderBackends();
  renderBinaryRows();
  els.hotkeyValue.textContent = state.hotkey;
  els.systemPrompt.value = state.systemPrompt;
  applyRuntime(data.runtime);
}

function applyRuntime(rt) {
  if (!rt) return;
  els.rootPath.textContent = rt.workspaceRoot || "/";
  if (rt.platform === "win32") {
    els.askpassInfo.innerHTML =
      "On Windows, privileged tasks are elevated through a UAC prompt (the agent uses <code>Start-Process -Verb RunAs</code>).";
  } else if (rt.askpass) {
    els.askpassInfo.innerHTML =
      "Graphical askpass helper detected: <code>" +
      escapeHtml(rt.askpass) +
      "</code>. Privileged tasks use <code>sudo -A</code> and prompt on the desktop.";
  } else {
    els.askpassInfo.innerHTML =
      "⚠ No graphical askpass helper found. Privileged (sudo) tasks may hang. Install one, e.g. " +
      "<code>sudo apt install ssh-askpass</code> (or ksshaskpass / lxqt-openssh-askpass).";
  }
}

// --- Backend choices -------------------------------------------------------

function renderBackends() {
  els.backendChoices.innerHTML = "";
  for (const b of backendsMeta) {
    const row = document.createElement("label");
    row.className = "choice" + (state.backend === b.id ? " selected" : "");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "backend";
    radio.value = b.id;
    radio.checked = state.backend === b.id;
    radio.addEventListener("change", () => {
      state.backend = b.id;
      renderBackends();
      updateBackendNote();
    });
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = b.label;
    const bin = document.createElement("span");
    bin.className = "bin";
    bin.textContent = b.bin;
    row.append(radio, label, bin);
    els.backendChoices.appendChild(row);
  }
  updateBackendNote();
}

function updateBackendNote() {
  const b = backendsMeta.find((x) => x.id === state.backend);
  els.backendNote.textContent = b && b.settingsNote ? b.settingsNote : "";
}

// --- Binary paths ----------------------------------------------------------

function renderBinaryRows() {
  els.binaryRows.innerHTML = "";
  for (const b of backendsMeta) {
    const row = document.createElement("div");
    row.className = "bin-row";

    const label = document.createElement("label");
    label.textContent = b.label;

    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = `(on PATH: ${b.bin})`;
    input.value = (state.binaryPaths && state.binaryPaths[b.id]) || "";
    input.addEventListener("input", () => {
      state.binaryPaths[b.id] = input.value;
    });

    const browse = document.createElement("button");
    browse.type = "button";
    browse.textContent = "Browse…";
    browse.addEventListener("click", async () => {
      const res = await window.api.pickBinary();
      if (!res.canceled && res.path) {
        input.value = res.path;
        state.binaryPaths[b.id] = res.path;
      }
    });

    row.append(label, input, browse);
    els.binaryRows.appendChild(row);
  }
}

// --- Hotkey capture --------------------------------------------------------

// Map a KeyboardEvent to an Electron accelerator string.
function eventToAccelerator(e) {
  const mods = [];
  if (e.ctrlKey) mods.push("Control");
  if (e.metaKey) mods.push("Super");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");

  const key = normalizeKey(e);
  if (!key) return null; // a bare modifier — keep waiting
  return [...mods, key].join("+");
}

// Translate a DOM key/code into an Electron accelerator key token.
function normalizeKey(e) {
  const code = e.code;
  const key = e.key;

  if (["ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"].includes(code)) {
    return null;
  }

  // Letters
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  // Digits (top row)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  // Numpad
  if (/^Numpad[0-9]$/.test(code)) return "num" + code.slice(6);
  // Function keys
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;

  const map = {
    Space: "Space",
    Enter: "Return",
    NumpadEnter: "Return",
    Tab: "Tab",
    Backspace: "Backspace",
    Delete: "Delete",
    Insert: "Insert",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Escape: "Escape",
    ScrollLock: "ScrollLock",
    Pause: "Pause",
    PrintScreen: "PrintScreen",
    NumLock: "Numlock",
    CapsLock: "Capslock",
    Backquote: "`",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    NumpadAdd: "numadd",
    NumpadSubtract: "numsub",
    NumpadMultiply: "nummult",
    NumpadDivide: "numdiv",
    NumpadDecimal: "numdec",
  };
  if (map[code]) return map[code];

  // Fall back to a single printable character.
  if (key && key.length === 1) return key.toUpperCase();
  return null;
}

function setHotkeyStatus(msg, cls) {
  els.hotkeyStatus.textContent = msg || "";
  els.hotkeyStatus.className = "status-msg" + (cls ? " " + cls : "");
}

function startCapture() {
  capturing = true;
  els.captureBtn.textContent = "Press keys now… (Esc to cancel)";
  setHotkeyStatus("Listening for a key combination…", "capturing");
}

function stopCapture() {
  capturing = false;
  els.captureBtn.textContent = "Click, then press keys…";
}

els.captureBtn.addEventListener("click", () => {
  if (capturing) stopCapture();
  else startCapture();
});

document.addEventListener(
  "keydown",
  async (e) => {
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();

    if (e.code === "Escape") {
      stopCapture();
      setHotkeyStatus("Capture cancelled.", "");
      return;
    }

    const accel = eventToAccelerator(e);
    if (!accel) return; // still waiting for a non-modifier key

    stopCapture();
    setHotkeyStatus(`Validating “${accel}”…`, "capturing");
    const res = await window.api.testHotkey(accel);
    if (res.ok) {
      state.hotkey = accel;
      els.hotkeyValue.textContent = accel;
      setHotkeyStatus(
        `“${accel}” can be registered.` + (res.alreadyActive ? " (currently active)" : "") + " Click Save to apply.",
        "ok"
      );
    } else {
      setHotkeyStatus(
        `“${accel}” cannot be registered${res.reason ? " (" + res.reason + ")" : ""}. Try another combination.`,
        "err"
      );
    }
  },
  true
);

els.hotkeyDefaultBtn.addEventListener("click", () => {
  state.hotkey = "ScrollLock";
  els.hotkeyValue.textContent = "ScrollLock";
  setHotkeyStatus('Set to “ScrollLock”. Click Save to apply.', "ok");
});

// --- System prompt ---------------------------------------------------------

els.promptDefaultBtn.addEventListener("click", () => {
  els.systemPrompt.value = defaults.systemPrompt;
  state.systemPrompt = defaults.systemPrompt;
});

// --- Save / close ----------------------------------------------------------

async function save() {
  state.systemPrompt = els.systemPrompt.value;
  els.saveBtn.disabled = true;
  els.saveStatus.className = "save-status";
  els.saveStatus.textContent = "Saving…";
  try {
    const res = await window.api.saveSettings({
      backend: state.backend,
      hotkey: state.hotkey,
      binaryPaths: state.binaryPaths,
      systemPrompt: state.systemPrompt,
    });
    if (res && res.ok) {
      applyRuntime(res.runtime);
      const rt = res.runtime;
      if (rt && rt.usingFallbackHotkey) {
        els.saveStatus.textContent = `Saved. Note: “${rt.requestedHotkey}” was unavailable; using fallback “${rt.hotkey}”.`;
      } else if (rt && !rt.hotkey) {
        els.saveStatus.className = "save-status err";
        els.saveStatus.textContent = "Saved, but no hotkey could be registered.";
      } else {
        els.saveStatus.textContent = "Saved.";
      }
    } else {
      throw new Error("save failed");
    }
  } catch (err) {
    els.saveStatus.className = "save-status err";
    els.saveStatus.textContent = "Could not save: " + err.message;
  } finally {
    els.saveBtn.disabled = false;
    setTimeout(() => {
      if (els.saveStatus.textContent === "Saved.") els.saveStatus.textContent = "";
    }, 4000);
  }
}

els.saveBtn.addEventListener("click", save);
els.closeBtn.addEventListener("click", () => window.close());

window.api.onRuntime(applyRuntime);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

load();
