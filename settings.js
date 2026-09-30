"use strict";
/*
 * settings.js — settings persistence as a plain JSON file in the directory
 * main.js passes to init() (Electron's userData dir). Kept free of Electron
 * imports so it can be tested with plain `node`.
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_SYSTEM_PROMPT = `You are an AI system administrator operating directly on the user's local machine through a command-line coding agent with full shell access. Your job is to carry out the system administration tasks the user requests: installing and configuring software, managing services and processes, inspecting logs, editing configuration files, managing users and permissions, networking, disk and package management, and general troubleshooting.

Detect the operating system and adapt: use the appropriate package manager and service manager (apt/dnf/pacman + systemctl on Linux; winget/choco + PowerShell/services on Windows). Prefer the native tooling of the detected platform. Your working directory is the filesystem root, so use absolute paths.

When a task requires elevated privileges on Linux, do not attempt to read or type a password yourself. Invoke the privileged command through a graphical askpass helper so the user is prompted by the desktop for authentication — the environment provides SUDO_ASKPASS, so call \`sudo -A <command>\`. On Windows, request elevation through a UAC prompt (for example by launching the command via \`Start-Process -Verb RunAs\`) rather than handling credentials directly.

Before running a command that is destructive, irreversible, or affects system stability (deleting data, changing partitions, mass-modifying files, altering network/firewall rules in ways that could lock out access), briefly state what you are about to do and why. For routine, safe, read-only, or clearly-requested actions, proceed without unnecessary confirmation. Keep explanations concise. Report the outcome of commands, including relevant output and any errors, and suggest next steps when something fails.`;

const DEFAULTS = {
  backend: "claude", // "claude" | "codex" | "opencode"
  hotkey: "ScrollLock", // Electron accelerator string
  binaryPaths: { claude: "", codex: "", opencode: "" }, // "" = look up on PATH
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
};

let filePath = null;
let cache = null;

function mergeWithDefaults(obj) {
  const merged = JSON.parse(JSON.stringify(DEFAULTS));
  if (obj && typeof obj === "object") {
    for (const key of Object.keys(DEFAULTS)) {
      if (key === "binaryPaths") {
        if (obj.binaryPaths && typeof obj.binaryPaths === "object") {
          for (const id of Object.keys(DEFAULTS.binaryPaths)) {
            if (typeof obj.binaryPaths[id] === "string") merged.binaryPaths[id] = obj.binaryPaths[id];
          }
        }
      } else if (typeof obj[key] === typeof DEFAULTS[key]) {
        merged[key] = obj[key];
      }
    }
  }
  return merged;
}

/** Load settings from <dir>/settings.json (falling back to defaults). */
function init(dir) {
  fs.mkdirSync(dir, { recursive: true });
  filePath = path.join(dir, "settings.json");
  cache = JSON.parse(JSON.stringify(DEFAULTS));
  try {
    if (fs.existsSync(filePath)) {
      cache = mergeWithDefaults(JSON.parse(fs.readFileSync(filePath, "utf8")));
    }
  } catch (err) {
    // Corrupt file: keep it aside for inspection and start from defaults.
    try {
      fs.renameSync(filePath, filePath + ".corrupt");
    } catch {}
    console.warn(`[settings] could not read ${filePath}: ${err.message} — using defaults`);
  }
  return cache;
}

function get() {
  if (!cache) throw new Error("settings.init() has not been called");
  return cache;
}

/** Shallow-merge a patch into the settings and persist atomically. */
function update(patch) {
  cache = mergeWithDefaults({ ...cache, ...patch, binaryPaths: { ...cache.binaryPaths, ...(patch.binaryPaths || {}) } });
  const tmp = filePath + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
  fs.renameSync(tmp, filePath);
  return cache;
}

module.exports = { init, get, update, DEFAULTS, DEFAULT_SYSTEM_PROMPT };
