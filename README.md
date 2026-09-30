# AI Sysadmin Launcher

A hotkey-triggered desktop launcher for **AI-assisted system administration** on
Linux and Windows. Press a global hotkey, type a request in plain language, and a
command-line AI coding agent (Claude Code, ChatGPT Codex, or opencode) carries out
the system-administration task on your local machine — installing software, managing
services, inspecting logs, editing configs, networking, disk/package management, and
troubleshooting.

Built with **Electron** (Node.js main process) for a reliable global hotkey, tray
icon, floating window, and identical behavior on Linux and Windows from one codebase.

> ⚠️ **This is an intentionally powerful local tool.** The agent runs with full
> permissions (no sandbox) and its working directory is the **filesystem root**
> (`/` on Linux, `C:\` on Windows) so it can operate on the whole system. Only run
> requests you understand. See [Security model](#security-model).

---

## How it works

- **Global hotkey** (default **Scroll Lock**, "Rollen" on German keyboards) toggles a
  small, frameless, always-on-top launcher window — even when the app is not focused.
- You type a request; the app spawns the selected CLI as a child process, passes your
  prompt as a command-line **argument** (never concatenated into a shell), and
  **streams** the output back into a scrollable conversation area as it arrives.
- Conversations are **continuous**: the app captures each backend's native session id
  and resumes the same session on the next turn, so the agent keeps full context
  without resending the transcript.
- The working directory (`cwd`) of every spawned CLI is the filesystem root, so the
  agent can act system-wide using absolute paths.

---

## Prerequisites

### 1. Node.js

Node.js 20+ and npm (for development / building).

### 2. One or more CLI backends — installed **and authenticated** separately

The app only *invokes* these; you must install and log in to each one yourself.

| Backend | Install (see each project's docs) | Notes |
|---|---|---|
| **Claude Code CLI** (`claude`) | `npm i -g @anthropic-ai/claude-code` | Auth: run `claude` once and sign in. |
| **ChatGPT Codex CLI** (`codex`) | `npm i -g @openai/codex` (or official installer) | Auth: `codex login`. |
| **opencode CLI** (`opencode`) | See opencode docs | Configure a provider/model. |

Verify each is on your `PATH` (`claude --help`, `codex --help`, `opencode --help`).
If a binary is **not** on `PATH`, set its full path in **Settings → Binary paths**.

### 3. Linux only — a graphical askpass helper (for `sudo` tasks)

A spawned process has no interactive terminal, so a plain `sudo` would hang forever
waiting for a password. The app instead sets `SUDO_ASKPASS` to a graphical helper and
the agent runs privileged commands with `sudo -A`, which pops up a desktop password
dialog. Install one of:

```bash
# Debian/Ubuntu/Mint
sudo apt install ssh-askpass        # or: ssh-askpass-gnome
# KDE
sudo apt install ksshaskpass
# LXQt
sudo apt install lxqt-openssh-askpass
# Fedora
sudo dnf install openssh-askpass
```

If none is found, the launcher shows a warning banner and privileged tasks may hang.

### 4. Linux only — tray icon support

The tray icon relies on your desktop's system-tray / AppIndicator support. On some
distros/desktops (GNOME, minimal setups) install the AppIndicator library and/or a
GNOME extension:

```bash
# Debian/Ubuntu/Mint
sudo apt install libappindicator3-1     # (or libayatana-appindicator3-1)
# GNOME also needs an extension such as "AppIndicator and KStatusNotifierItem Support"
```

If the tray never appears, you can still open the launcher with the global hotkey.

### Windows

- Privileged tasks are elevated via **UAC**: the agent launches commands with
  `Start-Process -Verb RunAs`, so Windows shows its own consent prompt. No askpass
  helper is needed.
- The tray icon works out of the box.

---

## Run in development

```bash
npm install
npm start
```

`npm install` downloads Electron. If your environment blocks npm install-scripts (so
the Electron binary isn't fetched), run the download step manually:

```bash
node node_modules/electron/install.js
```

Regenerate the app/tray icons (optional — they're committed):

```bash
npm run icons
```

On first launch:

- The tray icon appears; **left-click** it (or press the hotkey) to open the launcher.
- **Right-click** the tray for: *Show launcher · New conversation · Settings · Quit*.
- The active hotkey and backend are shown in the launcher's title bar.

### Using the launcher

| Action | Key |
|---|---|
| Show / hide launcher | the global hotkey (default **Scroll Lock**) |
| Send | **Enter** (or the **Send** button) |
| New line | **Shift+Enter** |
| Hide window (keep running) | **Esc** |
| Stop the running task | **Stop** button |
| New conversation (clear history) | **New** button, or tray menu |

---

## Settings

Open from the tray menu (**Settings…**). Everything persists to a JSON file in
Electron's `userData` directory and reloads on startup.

- **Backend** — choose Claude Code, Codex, or opencode.
- **Global hotkey** — click *Capture*, press your combo; the app validates that
  Electron can register it before saving.
- **Binary paths** — optional full path per CLI when it isn't on `PATH`.
- **System prompt** — editable, pre-filled with a sysadmin-oriented default. Claude
  Code receives it via `--append-system-prompt`; Codex and opencode have no
  per-invocation system-prompt flag, so it is **prepended to the first message** of
  each conversation.

---

## Packaging

Uses `electron-builder`. Icons are generated into `build/icon.png`.

```bash
npm run dist          # current platform
npm run dist:linux    # Linux AppImage + .deb
npm run dist:win      # Windows NSIS installer (setup .exe)
```

Output goes to `dist/`:

- **`AI Sysadmin Launcher-Setup-1.0.0.exe`** — Windows assisted (wizard) installer.
- **`ai-sysadmin-launcher-1.0.0-linux-amd64.deb`** — Debian/Ubuntu/Mint package.
- **`ai-sysadmin-launcher-1.0.0-linux-x86_64.AppImage`** — portable Linux build (when
  the AppImage target is enabled).

### What the installers set up

Both installers do more than copy files:

- **License + Security Notice must be accepted before install.** Both installers
  present the MIT License (Copyright © 2026 Dennis Michael Heine) together with the
  Security Notice ("⚠️ … THIS CAN BREAK YOUR SYSTEM - USE AT YOUR OWN RISK!") and
  require acceptance before anything is written to disk.
  - Windows: an NSIS license page ([`build/license.txt`](build/license.txt)) that the
    user must agree to before the install proceeds.
  - Linux: a debconf prompt shown during preconfiguration
    ([`build/deb-templates`](build/deb-templates) + [`build/deb-config.sh`](build/deb-config.sh));
    a preinst gate ([`build/deb-preinst.sh`](build/deb-preinst.sh)) aborts the install
    if it is not accepted. Install with `apt install ./…​.deb` (or gdebi / Software) so
    the prompt is shown; for a raw `dpkg -i` (which skips preconfiguration) accept via
    `AI_SYSADMIN_ACCEPT_LICENSE=yes dpkg -i …`.
- **Start Menu / application-menu shortcut.**
  - Windows: the NSIS installer creates Start Menu (and Desktop) shortcuts.
  - Linux: the `.deb` installs `/usr/share/applications/ai-sysadmin-launcher.desktop`,
    which appears in the desktop application menu.
- **Auto-start at login.**
  - Windows: a per-user `HKCU\…\CurrentVersion\Run` entry is written on install and
    removed on uninstall (see [`build/installer.nsh`](build/installer.nsh)).
  - Linux: the `.deb` post-install script writes
    `/etc/xdg/autostart/ai-sysadmin-launcher.desktop` (system-wide, all users) and the
    post-remove script deletes it (see [`build/deb-postinst.sh`](build/deb-postinst.sh)
    / [`build/deb-postrm.sh`](build/deb-postrm.sh)). The app starts hidden into the
    tray, so login auto-start is unobtrusive.
- **`.deb` depends on `ssh-askpass`** (a virtual package satisfied by `ssh-askpass`,
  `ssh-askpass-gnome`, `ksshaskpass`, …) so the graphical `sudo -A` password dialog is
  always available. `apt install ./…​.deb` pulls it in automatically.

The Linux post-install/-remove scripts reproduce electron-builder's default behavior
(binary symlink via `update-alternatives`, conditional SUID `chrome-sandbox`, AppArmor
profile) and only **add** the autostart entry on top — so nothing the default package
would do is lost.

### Build notes

- The `.deb`/AppImage build on Linux needs no extra tooling beyond what
  `electron-builder` fetches. electron-builder can also produce the Windows NSIS
  installer from Linux (no Wine required for an unsigned build).
- **If tool downloads hang:** electron-builder fetches Electron and the NSIS/winCodeSign
  toolchain from GitHub. On some networks the Node HTTP client stalls on GitHub's CDN.
  Work around it by pre-downloading those archives with `wget`/`curl` and serving them
  from a localhost mirror, then set
  `ELECTRON_MIRROR=http://127.0.0.1:PORT/` (Electron) and
  `ELECTRON_BUILDER_BINARIES_DOWNLOAD_OVERRIDE_URL=http://127.0.0.1:PORT`
  (NSIS/winCodeSign) before running the build.
- The installers are **unsigned**. Windows SmartScreen will warn on first run; on Linux
  this is not an issue.

---

## Backends & flags

All per-CLI logic lives in [`backends.js`](backends.js) — binary name, argument
building, session resume, system-prompt handling, and output parsing. **CLI flags
drift between versions**; verify against `claude --help`, `codex exec --help`, and
`opencode run --help` after installing/updating. Flags were verified accurate as of
**August 2026** (Claude Code v2.1.x, Codex v0.12x–v0.13x, opencode v1.1.x).

Summary of what the app runs (working directory is always the filesystem root):

- **Claude Code** — `claude -p <prompt> --dangerously-skip-permissions
  --output-format stream-json --verbose [--append-system-prompt <sys>]
  [--resume <session_id>]`. The session id is captured from the `stream-json`
  output of turn 1.
- **Codex** — `codex exec --dangerously-bypass-approvals-and-sandbox --json -C /
  --skip-git-repo-check <prompt>` (first turn) and
  `codex exec resume <session_id> … <prompt>` (subsequent turns). `-C /` and
  `--skip-git-repo-check` are **mandatory** at the filesystem root, otherwise
  `codex exec` refuses with "Not inside a trusted directory". `--full-auto` is
  **not** used (deprecated; only grants `workspace-write`).
- **opencode** — `opencode run --auto [--session <id>] <prompt>`. `--auto`
  auto-approves permissions (opencode has no OS sandbox); without it a permission
  question in a non-TTY child can hang. `--continue` resumes the most recent session.

If native session-id parsing ever fails for a backend, the app falls back to replaying
the prior turns inline so the conversation still works.

---

## Security model

- The agent runs with **maximum autonomy / no sandbox** on purpose — this is a local
  sysadmin tool. Treat it like a root shell with a natural-language front-end.
- The system prompt instructs the agent to **announce destructive/irreversible
  actions** before running them and to prefer your platform's native tooling.
- **Privilege escalation** is never handled by typing passwords into the agent:
  - **Linux** — `sudo -A` triggers the graphical askpass dialog (`SUDO_ASKPASS`).
  - **Windows** — elevation goes through a **UAC** consent prompt.
- Prompts are passed as process **arguments**, never string-concatenated into a shell
  (`shell: false`), avoiding shell-injection of the prompt text.

---

## Troubleshooting

- **"Could not launch … binary was not found on PATH"** — install/authenticate that
  CLI, or set its full path in **Settings → Binary paths**.
- **Hotkey shows a fallback** (`Ctrl+Shift+Space`) — your window manager reserves
  Scroll Lock. Pick a different combo in Settings, or use the fallback. The active
  binding is always shown in the launcher title bar.
- **`sudo` tasks hang (Linux)** — no askpass helper found. Install one (see
  Prerequisites) and restart the app.
- **No tray icon (Linux)** — install AppIndicator support (see Prerequisites); use
  the hotkey meanwhile.
- **Non-zero exit / errors** — stderr and exit codes are surfaced in the conversation
  area beneath the assistant's output.

---

## Project layout

```
main.js          Main process: hotkey (+fallback), tray, windows, child-process
                 spawning (cwd = filesystem root), buildChildEnv() with SUDO_ASKPASS
                 detection, settings load/save, output streaming to the renderer.
preload.js       Safe IPC bridge (contextIsolation; no Node in the renderer).
backends.js      Centralized per-CLI config: args, resume, system-prompt, parsing.
settings.js      JSON settings persistence + default system prompt.
renderer/        Launcher and Settings windows (HTML/CSS/JS).
scripts/         Icon generator (dependency-free PNG writer).
assets/, build/  Generated icons.
```

## License

MIT
