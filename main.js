"use strict";
/*
 * main.js — AI Sysadmin Launcher main process.
 *
 * Responsibilities:
 *   - global hotkey registration (with fallback when the WM reserves the key)
 *   - tray icon + context menu
 *   - frameless always-on-top launcher window + settings window lifecycle
 *   - spawning the selected CLI backend with cwd = filesystem root
 *   - buildChildEnv() with graphical SUDO_ASKPASS detection (Linux)
 *   - streaming parsed backend output to the renderer
 *   - loading/saving settings and keeping renderers in sync
 */

const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, dialog, nativeImage } =
  require("electron");
const path = require("path");
const fs = require("fs");
const spawn = require("cross-spawn");

const backends = require("./backends");
const settings = require("./settings");

const IS_WIN = process.platform === "win32";
const FALLBACK_HOTKEY = "CommandOrControl+Shift+Space";

// ---------------------------------------------------------------------------
// Single instance — a second launch just reveals the existing window.
// If we don't get the lock, quit and skip all further setup below.
// ---------------------------------------------------------------------------

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------

let launcherWin = null;
let settingsWin = null;
let tray = null;
let isQuitting = false;

let activeHotkey = null; // the accelerator actually registered
let usingFallbackHotkey = false;
let askpassPath = null; // detected graphical askpass helper, or null

// Conversation + run state.
const conversation = []; // [{ role: "user"|"assistant", content: string }]
let sessionIds = {}; // { [backendId]: sessionId } — native resume ids per backend
let child = null; // currently running CLI child process
let currentTurn = null; // accumulator for the in-flight assistant turn

// ---------------------------------------------------------------------------
// Graphical askpass detection (Linux privilege escalation via `sudo -A`)
// ---------------------------------------------------------------------------

// Candidate graphical askpass binaries across desktops/distros.
const ASKPASS_CANDIDATES = [
  "/usr/bin/ssh-askpass",
  "/usr/bin/ksshaskpass",
  "/usr/bin/lxqt-openssh-askpass",
  "/usr/bin/lxsudo", // not askpass but present alongside on LXQt
  "/usr/lib/ssh/x11-ssh-askpass",
  "/usr/libexec/openssh/ssh-askpass",
  "/usr/libexec/openssh/gnome-ssh-askpass",
  "/usr/lib/openssh/gnome-ssh-askpass",
  "/usr/bin/ssh-askpass-fullscreen",
  "/usr/bin/x11-ssh-askpass",
  "/usr/bin/qt4-ssh-askpass",
];

function detectAskpass() {
  if (IS_WIN) return null; // Windows uses UAC, no askpass needed
  // Respect an existing SUDO_ASKPASS from the environment first.
  if (process.env.SUDO_ASKPASS && fileExists(process.env.SUDO_ASKPASS)) {
    return process.env.SUDO_ASKPASS;
  }
  for (const p of ASKPASS_CANDIDATES) {
    if (p.includes("lxsudo")) continue; // skip the non-askpass entry for SUDO_ASKPASS
    if (fileExists(p)) return p;
  }
  // Last resort: `which ssh-askpass` in case it lives somewhere unusual.
  try {
    const out = spawn.sync("sh", ["-c", "command -v ssh-askpass ksshaskpass lxqt-openssh-askpass 2>/dev/null | head -n1"], {
      encoding: "utf8",
    });
    const found = (out.stdout || "").trim().split("\n")[0];
    if (found && fileExists(found)) return found;
  } catch {}
  return null;
}

function fileExists(p) {
  try {
    fs.accessSync(p, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Child-process environment
// ---------------------------------------------------------------------------

/*
 * buildChildEnv() — the environment handed to every spawned CLI.
 * On Linux it injects SUDO_ASKPASS (when a helper was found) so the system
 * prompt's `sudo -A <command>` triggers a desktop password dialog instead of
 * hanging on a missing TTY. SUDO_ASKPASS alone is inert unless `-A` is used,
 * which is exactly what the agent is told to do.
 */
function buildChildEnv() {
  const env = { ...process.env };
  if (!IS_WIN && askpassPath) {
    env.SUDO_ASKPASS = askpassPath;
  }
  // Encourage machine-readable, non-interactive behavior from the CLIs.
  env.CI = env.CI || "1";
  env.TERM = env.TERM || "dumb";
  env.NO_COLOR = "1";
  env.CLICOLOR = "0";
  return env;
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

function createLauncherWindow() {
  launcherWin = new BrowserWindow({
    width: 720,
    height: 520,
    minWidth: 420,
    minHeight: 320,
    show: false,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    transparent: false,
    backgroundColor: "#0f1420",
    icon: path.join(__dirname, "assets", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  launcherWin.setAlwaysOnTop(true, "screen-saver");
  launcherWin.loadFile(path.join(__dirname, "renderer", "launcher.html"));

  // Hide instead of close (X / OS close) so the app keeps living in the tray.
  // An explicit close starts a fresh session on next open.
  launcherWin.on("close", (e) => {
    if (!isQuitting) {
      e.preventDefault();
      hideLauncher(true);
    }
  });

  // Auto-hide when focus is lost, so it behaves like a spotlight launcher.
  // Losing focus is NOT a close — keep the conversation so the user can click
  // away (e.g. to verify what the agent did) and come back to the same session.
  launcherWin.on("blur", () => {
    if (settingsWin && settingsWin.isVisible()) return; // don't hide while editing settings
    if (launcherWin && launcherWin.isVisible() && !launcherWin.webContents.isDevToolsOpened()) {
      hideLauncher(false);
    }
  });

  launcherWin.webContents.on("did-finish-load", () => pushRuntime());
}

function centerLauncher() {
  if (!launcherWin) return;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const { x, y, width, height } = display.workArea;
  const [w, h] = launcherWin.getSize();
  launcherWin.setPosition(Math.round(x + (width - w) / 2), Math.round(y + (height - h) / 2.6));
}

function showLauncher() {
  if (!launcherWin) createLauncherWindow();
  centerLauncher();
  launcherWin.show();
  launcherWin.focus();
  launcherWin.webContents.send("chat:event", { type: "focus" });
}

// Hide the launcher. When `startNewSession` is true (explicit closes — Esc, the
// ✕ button, an OS close, or toggling off with the hotkey) the conversation is
// cleared so the next open starts a fresh session. Blur-driven auto-hide passes
// false, so an accidental focus loss keeps the ongoing conversation intact.
// A running task is never interrupted: while the CLI is still working the reset
// is skipped (it would kill the child) and applies on the next close instead.
function hideLauncher(startNewSession) {
  if (launcherWin && launcherWin.isVisible()) launcherWin.hide();
  if (startNewSession && !child) newConversation(false);
}

function toggleLauncher() {
  if (!launcherWin) createLauncherWindow();
  if (launcherWin.isVisible()) hideLauncher(true); // toggling off = an explicit close
  else showLauncher();
}

function createSettingsWindow() {
  if (settingsWin) {
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  settingsWin = new BrowserWindow({
    width: 640,
    height: 720,
    minWidth: 520,
    minHeight: 520,
    show: false,
    title: "AI Sysadmin Launcher — Settings",
    autoHideMenuBar: true,
    backgroundColor: "#0f1420",
    icon: path.join(__dirname, "assets", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  settingsWin.setMenuBarVisibility(false);
  settingsWin.loadFile(path.join(__dirname, "renderer", "settings.html"));
  settingsWin.once("ready-to-show", () => settingsWin.show());
  settingsWin.on("closed", () => {
    settingsWin = null;
  });
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------

function trayImage() {
  const p = path.join(__dirname, "assets", IS_WIN ? "icon.png" : "tray.png");
  const img = nativeImage.createFromPath(p);
  if (!IS_WIN) img.setTemplateImage(false);
  return img.isEmpty() ? nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")) : img;
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip("AI Sysadmin Launcher");
  refreshTrayMenu();

  // Left click toggles; right click shows the menu (handled by Electron).
  tray.on("click", () => toggleLauncher());
  if (IS_WIN) tray.on("double-click", () => showLauncher());
}

function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: `Hotkey: ${activeHotkey || "(none)"}${usingFallbackHotkey ? " (fallback)" : ""}`, enabled: false },
    { label: `Backend: ${backendLabel()}`, enabled: false },
    { type: "separator" },
    { label: "Show launcher", click: () => showLauncher() },
    { label: "New conversation", click: () => newConversation(true) },
    { label: "Settings…", click: () => createSettingsWindow() },
    { type: "separator" },
    { label: "Quit", click: () => quitApp() },
  ]);
  tray.setContextMenu(menu);
}

function backendLabel() {
  const b = backends.get(settings.get().backend);
  return b ? b.label : settings.get().backend;
}

// ---------------------------------------------------------------------------
// Hotkey registration (with fallback)
// ---------------------------------------------------------------------------

function registerHotkey(preferred) {
  globalShortcut.unregisterAll();
  usingFallbackHotkey = false;
  activeHotkey = null;

  const tryReg = (accel) => {
    try {
      // register() returns false if the OS/WM rejected it; it can also throw
      // for a malformed accelerator.
      return globalShortcut.register(accel, () => toggleLauncher()) && globalShortcut.isRegistered(accel);
    } catch (err) {
      console.warn(`[hotkey] register("${accel}") threw: ${err.message}`);
      return false;
    }
  };

  if (preferred && tryReg(preferred)) {
    activeHotkey = preferred;
  } else {
    if (preferred) {
      console.warn(
        `[hotkey] could not register "${preferred}" (the window manager may reserve it). ` +
          `Falling back to "${FALLBACK_HOTKEY}".`
      );
    }
    if (tryReg(FALLBACK_HOTKEY)) {
      activeHotkey = FALLBACK_HOTKEY;
      usingFallbackHotkey = preferred !== FALLBACK_HOTKEY;
    } else {
      console.error(`[hotkey] failed to register both "${preferred}" and the fallback. No hotkey is active.`);
      activeHotkey = null;
    }
  }

  refreshTrayMenu();
  pushRuntime();
  return { active: activeHotkey, fallback: usingFallbackHotkey };
}

// ---------------------------------------------------------------------------
// Runtime info broadcast to renderers
// ---------------------------------------------------------------------------

function runtimeInfo() {
  const s = settings.get();
  const b = backends.get(s.backend);
  return {
    hotkey: activeHotkey,
    requestedHotkey: s.hotkey,
    usingFallbackHotkey,
    fallbackHotkey: FALLBACK_HOTKEY,
    backend: s.backend,
    backendLabel: b ? b.label : s.backend,
    workspaceRoot: backends.WORKSPACE_ROOT,
    platform: process.platform,
    askpass: askpassPath,
    askpassMissing: !IS_WIN && !askpassPath,
    running: !!child,
  };
}

function pushRuntime() {
  const info = runtimeInfo();
  for (const w of [launcherWin, settingsWin]) {
    if (w && !w.isDestroyed()) w.webContents.send("runtime:update", info);
  }
}

// ---------------------------------------------------------------------------
// Conversation helpers
// ---------------------------------------------------------------------------

function sendChat(event) {
  if (launcherWin && !launcherWin.isDestroyed()) launcherWin.webContents.send("chat:event", event);
}

function newConversation(showWindow) {
  if (child) killChild();
  conversation.length = 0;
  sessionIds = {};
  currentTurn = null;
  sendChat({ type: "reset" });
  if (showWindow) showLauncher();
}

function killChild() {
  if (!child) return;
  try {
    if (IS_WIN) {
      // Kill the whole tree on Windows; CLIs spawn shells/subprocesses.
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
    } else {
      child.kill("SIGTERM");
      const ref = child;
      setTimeout(() => {
        try {
          if (ref && !ref.killed) ref.kill("SIGKILL");
        } catch {}
      }, 2000);
    }
  } catch (err) {
    console.warn(`[run] kill failed: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Running a turn against the selected backend
// ---------------------------------------------------------------------------

function handleSend(text) {
  text = String(text || "").trim();
  if (!text) return;
  if (child) {
    sendChat({ type: "notice", level: "warn", text: "A task is already running. Press Stop first." });
    return;
  }

  const s = settings.get();
  const backend = backends.get(s.backend);
  if (!backend) {
    sendChat({ type: "notice", level: "error", text: `Unknown backend "${s.backend}". Open Settings to fix this.` });
    return;
  }

  // Record and render the user's message.
  conversation.push({ role: "user", content: text });
  sendChat({ type: "user", text });

  const sessionId = sessionIds[backend.id] || null;
  const treatAsFirst = !sessionId;

  // Transcript-replay fallback: only when we have prior turns but no native
  // session id (parsing failed on a previous turn). Exclude the just-added
  // user message from the replayed context.
  let replayTurns = null;
  if (treatAsFirst && conversation.length > 1) {
    replayTurns = conversation.slice(0, -1);
  }

  const prompt = backends.preparePrompt({
    backend,
    text,
    systemPrompt: s.systemPrompt,
    treatAsFirst,
    replayTurns,
  });

  const args = backend.buildArgs({
    prompt: backends.guardArgvPrompt(prompt),
    // Claude gets the system prompt natively; others got it prepended above.
    systemPrompt: backend.systemPromptHandling === "native" ? s.systemPrompt : undefined,
    sessionId,
  });

  const binPath = resolveBinary(backend, s);

  // Start the assistant turn in the UI.
  currentTurn = { text: "", backendId: backend.id, hadError: false };
  sendChat({ type: "turn-start", backend: backend.label, workspaceRoot: backends.WORKSPACE_ROOT });

  spawnRun(backend, binPath, args);
}

function resolveBinary(backend, s) {
  const override = (s.binaryPaths && s.binaryPaths[backend.id] || "").trim();
  return override || backend.bin;
}

function spawnRun(backend, binPath, args) {
  const cb = makeCallbacks(backend);
  const parser = backend.makeParser(cb);

  let proc;
  try {
    proc = spawn(binPath, args, {
      cwd: backends.WORKSPACE_ROOT, // OS-level workspace root for ANY CLI
      env: buildChildEnv(), // includes SUDO_ASKPASS on Linux
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      // shell: false (default) — args are passed as an array; the prompt is
      // never string-concatenated into a shell.
    });
  } catch (err) {
    finishTurn(backend, { spawnError: err, binPath });
    return;
  }

  child = proc;
  pushRuntime();

  proc.stdout && proc.stdout.setEncoding("utf8");
  proc.stderr && proc.stderr.setEncoding("utf8");
  proc.stdout && proc.stdout.on("data", (d) => parser.stdout(d));
  proc.stderr && proc.stderr.on("data", (d) => parser.stderr(d));

  proc.on("error", (err) => {
    // ENOENT etc. — surfaced with a hint to set the binary path in Settings.
    finishTurn(backend, { spawnError: err, binPath });
  });

  proc.on("close", (code, signal) => {
    try {
      parser.end();
    } catch {}
    if (child === proc) child = null;
    finishTurn(backend, { code, signal });
  });
}

// Callbacks the backend parser drives. They translate parser events into the
// UI's chat protocol and accumulate the assistant transcript.
function makeCallbacks(backend) {
  return {
    text: (chunk) => {
      if (!chunk) return;
      if (currentTurn) currentTurn.text += chunk;
      sendChat({ type: "text", text: chunk });
    },
    status: (line) => sendChat({ type: "status", text: line }),
    log: (line) => sendChat({ type: "log", text: line }),
    error: (line) => {
      if (currentTurn) currentTurn.hadError = true;
      sendChat({ type: "notice", level: "error", text: line });
    },
    sessionId: (id) => {
      if (id) sessionIds[backend.id] = id;
    },
  };
}

function finishTurn(backend, { code, signal, spawnError, binPath } = {}) {
  if (child) child = null;

  if (spawnError) {
    const notFound = spawnError.code === "ENOENT";
    const msg = notFound
      ? `Could not launch "${binPath}". The ${backend.label} binary was not found on PATH.\n` +
        `Install/authenticate it, or set its full path in Settings → Binary path.`
      : `Failed to start ${backend.label}: ${spawnError.message}`;
    sendChat({ type: "notice", level: "error", text: msg });
  } else if (typeof code === "number" && code !== 0) {
    // Non-zero exit — stderr was already streamed as log lines; summarize.
    const detail = signal ? ` (signal ${signal})` : "";
    if (!(currentTurn && currentTurn.hadError)) {
      sendChat({
        type: "notice",
        level: "error",
        text: `${backend.label} exited with code ${code}${detail}. See the log lines above for details.`,
      });
    }
  } else if (signal) {
    sendChat({ type: "notice", level: "warn", text: `Task stopped (${signal}).` });
  }

  // Commit the assistant turn to the conversation model (even if partial).
  if (currentTurn) {
    const content = currentTurn.text.trim();
    conversation.push({ role: "assistant", content: content || "(no textual output)" });
    currentTurn = null;
  }

  sendChat({ type: "turn-end", code: typeof code === "number" ? code : null });
  pushRuntime();
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function wireIpc() {
  ipcMain.on("chat:send", (_e, text) => handleSend(text));
  ipcMain.on("chat:cancel", () => {
    if (child) {
      sendChat({ type: "notice", level: "warn", text: "Stopping…" });
      killChild();
    }
  });
  ipcMain.on("chat:new", () => newConversation(false));
  // Esc / the ✕ button are explicit closes → start a fresh session on next open.
  ipcMain.on("window:hide", () => hideLauncher(true));
  ipcMain.on("settings:open", () => createSettingsWindow());

  ipcMain.handle("runtime:get", () => runtimeInfo());

  ipcMain.handle("settings:get", () => {
    return {
      settings: settings.get(),
      defaults: { systemPrompt: settings.DEFAULT_SYSTEM_PROMPT },
      backends: backends.list().map((b) => ({
        id: b.id,
        label: b.label,
        bin: b.bin,
        systemPromptHandling: b.systemPromptHandling,
        settingsNote: b.settingsNote || "",
      })),
      runtime: runtimeInfo(),
      fallbackHotkey: FALLBACK_HOTKEY,
    };
  });

  ipcMain.handle("settings:save", (_e, patch) => {
    const prev = settings.get();
    const next = settings.update(patch || {});
    // Re-register the hotkey if it changed.
    if (next.hotkey !== prev.hotkey) registerHotkey(next.hotkey);
    refreshTrayMenu();
    pushRuntime();
    return { ok: true, settings: next, runtime: runtimeInfo() };
  });

  // Validate that Electron can actually register an accelerator, without
  // disturbing the live hotkey. We test by registering then immediately
  // unregistering, then restoring the current binding.
  ipcMain.handle("hotkey:test", (_e, accelerator) => {
    accelerator = String(accelerator || "").trim();
    if (!accelerator) return { ok: false, reason: "empty" };
    // Can't test the one that's already registered; report it as valid.
    if (accelerator === activeHotkey) return { ok: true, alreadyActive: true };
    let ok = false;
    try {
      ok = globalShortcut.register(accelerator, () => {}) && globalShortcut.isRegistered(accelerator);
    } catch (err) {
      return { ok: false, reason: err.message };
    } finally {
      try {
        globalShortcut.unregister(accelerator);
      } catch {}
      // Make sure the real hotkey is still registered after the probe.
      if (activeHotkey && !globalShortcut.isRegistered(activeHotkey)) {
        try {
          globalShortcut.register(activeHotkey, () => toggleLauncher());
        } catch {}
      }
    }
    return { ok, reason: ok ? "" : "rejected by OS/window manager" };
  });

  ipcMain.handle("dialog:pick-binary", async () => {
    const win = settingsWin || launcherWin;
    const res = await dialog.showOpenDialog(win, {
      title: "Select CLI binary",
      properties: ["openFile"],
      filters: IS_WIN
        ? [{ name: "Executables", extensions: ["exe", "cmd", "bat"] }, { name: "All files", extensions: ["*"] }]
        : [{ name: "All files", extensions: ["*"] }],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    return { canceled: false, path: res.filePaths[0] };
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

function quitApp() {
  isQuitting = true;
  if (child) killChild();
  app.quit();
}

// Only wire up the app if we own the single-instance lock; otherwise we are a
// duplicate launch that has already called app.quit() above.
if (gotSingleInstanceLock) {
  app.on("second-instance", () => showLauncher());

  // Keep running with no windows (tray app).
  app.on("window-all-closed", () => {
    // Do nothing — the tray keeps the app alive. (Prevents default quit.)
  });

  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
  });

  app.whenReady().then(onReady);
}

function onReady() {
  // Load settings from userData.
  settings.init(app.getPath("userData"));

  // Detect a graphical askpass helper for `sudo -A` (Linux only).
  askpassPath = detectAskpass();
  if (!IS_WIN && !askpassPath) {
    console.warn(
      "[askpass] no graphical askpass helper found. Privileged (sudo) tasks may hang.\n" +
        "          Install one, e.g.:  sudo apt install ssh-askpass    (or ksshaskpass / lxqt-openssh-askpass)"
    );
  }

  if (app.dock) app.dock.hide(); // macOS niceness; harmless elsewhere

  createLauncherWindow();
  createTray();
  wireIpc();
  registerHotkey(settings.get().hotkey);

  console.log(
    `[ready] backend=${settings.get().backend} hotkey=${activeHotkey}` +
      `${usingFallbackHotkey ? " (fallback)" : ""} workspaceRoot=${backends.WORKSPACE_ROOT}` +
      ` askpass=${askpassPath || "none"}`
  );
}
