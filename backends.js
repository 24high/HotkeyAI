"use strict";
/*
 * backends.js — central configuration for the three CLI backends.
 *
 * ALL per-CLI knowledge lives here: binary name, argument building, session
 * resume, system-prompt handling, and output-stream parsing. main.js only
 * spawns processes and forwards parsed events to the UI.
 *
 * IMPORTANT: These flags drift between tool versions. Verify against
 *   `claude --help`, `codex exec --help`, `opencode run --help`
 * after installing/updating a CLI. Verified accurate as of Aug 2026
 * (Claude Code v2.1.x, Codex v0.12x–v0.13x, opencode v1.1.x).
 *
 * This module is plain Node (no Electron imports) so it can be tested with
 * `node` directly.
 */

// Working root for every backend: the filesystem root. The OS-level guarantee
// is the `cwd` option of the spawned child process (set in main.js); Codex
// additionally takes `-C <dir>` because `codex exec` validates its own root.
const WORKSPACE_ROOT = process.platform === "win32" ? "C:\\" : "/";

// Claude Code on Windows: --dangerously-skip-permissions combined with
// --resume in -p mode has had bugs (anthropics/claude-code#36139). If resume
// turns fail on Windows, flip this to true to use
// `--permission-mode bypassPermissions` instead of the flag above.
const CLAUDE_USE_PERMISSION_MODE_FLAG = false;

// Replayed-transcript fallback is capped so the prompt stays well under
// command-line length limits (Windows is the tight one at ~32 KB).
const MAX_REPLAY_CHARS = 12000;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const truncate = (s, n) => {
  s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
};

// Strip ANSI escape sequences (CSI + OSC) and normalize carriage returns.
function stripAnsi(s) {
  return String(s)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "") // OSC
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "") // CSI
    .replace(/\r+\n/g, "\n")
    .replace(/\r/g, "\n");
}

// Some arg parsers would treat a prompt starting with "-" as a flag. A single
// leading space keeps it positional everywhere without changing its meaning.
function guardArgvPrompt(prompt) {
  return prompt.startsWith("-") ? " " + prompt : prompt;
}

// Line-buffered NDJSON feeder. Non-JSON lines are routed to cb.log so stray
// CLI warnings never get lost.
function ndjsonFeeder(onEvent, cb) {
  let buf = "";
  const eat = (line) => {
    line = line.trim();
    if (!line) return;
    let ev = null;
    try {
      ev = JSON.parse(line);
    } catch {
      cb.log(line + "\n");
      return;
    }
    try {
      onEvent(ev);
    } catch (err) {
      cb.log(`[parser error] ${err.message}\n`);
    }
  };
  return {
    push(chunk) {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        eat(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    },
    end() {
      eat(buf);
      buf = "";
    },
  };
}

// Emit a block of assistant text, separating it from a previous block with a
// blank line (mirrors how the CLIs render multiple message blocks).
function emitBlock(cb, st, text) {
  if (!text) return;
  cb.text(st.sawText ? "\n\n" + text : text);
  st.sawText = true;
}

function summarizeToolInput(input) {
  if (!input || typeof input !== "object") return "";
  const v =
    input.command || input.file_path || input.path || input.pattern || input.url || input.description;
  return truncate(typeof v === "string" ? v : JSON.stringify(input), 120);
}

// ---------------------------------------------------------------------------
// Prompt composition (system prompt + transcript-replay fallback)
// ---------------------------------------------------------------------------

/*
 * Builds the final prompt string for one turn.
 *  - Claude Code gets the system prompt natively via --append-system-prompt,
 *    so nothing is prepended for it.
 *  - Codex and opencode have no reliable per-invocation system-prompt flag
 *    (systemPromptHandling: "prepend"), so the system prompt is prepended to
 *    the first prompt of each session.
 *  - replayTurns is the last-resort fallback when native session resume is
 *    unavailable (session-id parsing failed): prior turns are replayed inline
 *    so the conversation still works. `treatAsFirst` is true in that case too,
 *    because the CLI will start a brand-new session.
 */
function preparePrompt({ backend, text, systemPrompt, treatAsFirst, replayTurns }) {
  let prompt = text;

  if (replayTurns && replayTurns.length) {
    let ctx = replayTurns
      .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`)
      .join("\n\n");
    if (ctx.length > MAX_REPLAY_CHARS) ctx = "…" + ctx.slice(-MAX_REPLAY_CHARS);
    prompt =
      "[Context: earlier turns of this conversation, replayed because native session resume was unavailable]\n" +
      ctx +
      "\n[End of context]\n\n" +
      prompt;
  }

  if (treatAsFirst && backend.systemPromptHandling === "prepend" && systemPrompt && systemPrompt.trim()) {
    prompt = systemPrompt.trim() + "\n\n---\n\n" + prompt;
  }
  return prompt;
}

// ---------------------------------------------------------------------------
// Claude Code CLI
// ---------------------------------------------------------------------------

function claudeEventHandler(cb, st) {
  return (ev) => {
    if (ev && ev.session_id && !st.gotSession) {
      st.gotSession = true;
      cb.sessionId(String(ev.session_id));
    }
    if (!ev || typeof ev !== "object") return;
    switch (ev.type) {
      case "assistant": {
        const content = ev.message && ev.message.content;
        if (!Array.isArray(content)) break;
        for (const block of content) {
          if (block.type === "text" && block.text) {
            emitBlock(cb, st, block.text);
          } else if (block.type === "tool_use") {
            cb.status(`${block.name}: ${summarizeToolInput(block.input)}`);
          }
        }
        break;
      }
      case "result": {
        if (ev.is_error) {
          cb.error(typeof ev.result === "string" && ev.result ? ev.result : ev.subtype || "error");
        } else if (!st.sawText && typeof ev.result === "string" && ev.result) {
          // Text was never streamed (unexpected) — fall back to the summary.
          emitBlock(cb, st, ev.result);
        }
        const bits = [];
        if (typeof ev.duration_ms === "number") bits.push((ev.duration_ms / 1000).toFixed(1) + "s");
        if (typeof ev.total_cost_usd === "number") bits.push("$" + ev.total_cost_usd.toFixed(4));
        if (bits.length) cb.status("done · " + bits.join(" · "));
        break;
      }
      // "system" (init) and "user" (tool results echoed back) are not shown.
    }
  };
}

const claude = {
  id: "claude",
  label: "Claude Code CLI",
  bin: "claude",
  resumeStrategy: "native-session-id",
  // System prompt is passed natively via --append-system-prompt every turn.
  systemPromptHandling: "native",
  settingsNote:
    "System prompt is sent natively via --append-system-prompt on every turn.",

  // Non-interactive print mode + skip all permission prompts.
  // Claude Code has no separate "no sandbox" flag; skip-permissions IS the
  // full-access switch. The working root is set via the child-process cwd —
  // Claude Code has no --cwd flag, and --add-dir would only add supplementary
  // directories without changing the primary root.
  buildArgs: ({ prompt, systemPrompt, sessionId }) => {
    const args = [
      "-p", prompt,
      CLAUDE_USE_PERMISSION_MODE_FLAG ? "--permission-mode" : "--dangerously-skip-permissions",
      ...(CLAUDE_USE_PERMISSION_MODE_FLAG ? ["bypassPermissions"] : []),
      "--output-format", "stream-json", // incremental streaming to stdout
      "--verbose",                       // required for stream-json in -p mode
    ];
    if (systemPrompt) args.push("--append-system-prompt", systemPrompt);
    if (sessionId) args.push("--resume", sessionId); // native session resume
    return args;
  },

  // Turn 1's stream-json output contains a session_id — it is captured and
  // passed back as sessionId on the next turn.
  makeParser(cb) {
    const st = { sawText: false, gotSession: false };
    const feeder = ndjsonFeeder(claudeEventHandler(cb, st), cb);
    return {
      stdout: (chunk) => feeder.push(chunk),
      stderr: (chunk) => cb.log(stripAnsi(chunk)),
      end: () => feeder.end(),
    };
  },
};

// ---------------------------------------------------------------------------
// ChatGPT Codex CLI
// ---------------------------------------------------------------------------

function codexEventHandler(cb, st) {
  return (ev) => {
    if (!ev || typeof ev !== "object") return;

    // --- Current JSONL schema (`codex exec --json`) ---
    const t = ev.type;
    if (t === "thread.started" && ev.thread_id) {
      cb.sessionId(String(ev.thread_id));
    } else if (t === "item.started" || t === "item.updated" || t === "item.completed") {
      const item = ev.item || {};
      if (item.type === "agent_message") {
        if (t === "item.completed" && typeof item.text === "string") emitBlock(cb, st, item.text);
      } else if (t === "item.started") {
        const label =
          item.type === "command_execution"
            ? `exec: ${truncate(item.command, 120)}`
            : item.type === "file_change"
              ? "editing files"
              : item.type === "web_search"
                ? `search: ${truncate(item.query || "", 80)}`
                : item.type === "reasoning"
                  ? null // too noisy
                  : String(item.type || "");
        if (label) cb.status(label);
      } else if (t === "item.completed" && item.type === "command_execution" &&
                 typeof item.exit_code === "number" && item.exit_code !== 0) {
        cb.status(`command exited ${item.exit_code}`);
      }
    } else if (t === "turn.completed") {
      const u = ev.usage;
      if (u) cb.status(`tokens: ${u.input_tokens ?? "?"} in / ${u.output_tokens ?? "?"} out`);
    } else if (t === "turn.failed") {
      cb.error((ev.error && ev.error.message) || "turn failed");
    } else if (t === "error") {
      cb.error(ev.message || "error");
    }

    // --- Legacy schema ({id, msg:{type,...}}, older codex releases) ---
    const m = ev.msg;
    if (m && typeof m === "object") {
      switch (m.type) {
        case "session_configured":
          if (m.session_id) cb.sessionId(String(m.session_id));
          break;
        case "agent_message":
          if (typeof m.message === "string") emitBlock(cb, st, m.message);
          break;
        case "exec_command_begin":
          cb.status(`exec: ${truncate(Array.isArray(m.command) ? m.command.join(" ") : m.command, 120)}`);
          break;
        case "error":
          cb.error(m.message || "error");
          break;
      }
    }
  };
}

const codex = {
  id: "codex",
  label: "ChatGPT Codex CLI",
  bin: "codex",
  resumeStrategy: "native-session-id",
  // No reliable per-invocation system-prompt flag: it is prepended to the
  // first prompt of each session (see preparePrompt).
  systemPromptHandling: "prepend",
  settingsNote:
    "Codex has no per-run system prompt flag — the launcher prepends the system prompt to the first message of each conversation.",

  // Non-interactive exec mode. Full autonomy = bypass approvals AND sandbox.
  // Do NOT use --full-auto (deprecated since v0.128; only grants
  // workspace-write and overrides --sandbox danger-full-access).
  buildArgs: ({ prompt, sessionId }) => {
    const rootArgs = [
      "-C", WORKSPACE_ROOT,     // working root = filesystem root
      "--skip-git-repo-check",  // MANDATORY at / — exec refuses non-git dirs otherwise
    ];
    if (sessionId) {
      return [
        "exec", "resume", sessionId,
        "--dangerously-bypass-approvals-and-sandbox",
        "--json", ...rootArgs, prompt,
      ];
    }
    return [
      "exec",
      "--dangerously-bypass-approvals-and-sandbox", // alias: --yolo
      "--json", ...rootArgs, prompt,
    ];
  },

  // Codex writes sessions to ~/.codex/sessions and exposes a thread/session id
  // in the --json event stream — captured for `exec resume <id>`.
  // Alternative if this ever breaks: `codex exec resume --last "<prompt>"`.
  makeParser(cb) {
    const st = { sawText: false };
    const feeder = ndjsonFeeder(codexEventHandler(cb, st), cb);
    return {
      stdout: (chunk) => feeder.push(chunk),
      stderr: (chunk) => cb.log(stripAnsi(chunk)), // human-readable progress log
      end: () => feeder.end(),
    };
  },
};

// ---------------------------------------------------------------------------
// opencode CLI
// ---------------------------------------------------------------------------

const opencode = {
  id: "opencode",
  label: "opencode CLI",
  bin: "opencode",
  resumeStrategy: "native-session-id",
  // No per-invocation system-prompt flag: either configure an agent via
  // `opencode agent create` / opencode.json, or let the launcher prepend it to
  // the first prompt (which is what happens here).
  systemPromptHandling: "prepend",
  settingsNote:
    "opencode has no per-run system prompt flag — the launcher prepends the system prompt to the first message of each conversation (alternatively configure it in opencode.json).",
  // If session-id parsing fails, `opencode run --continue` (most recent
  // session) keeps the conversation going without replaying the transcript.
  fallbackContinueArgs: ["--continue"],

  // Non-interactive run. --auto auto-approves any permission not explicitly
  // denied (opencode has no OS sandbox; this is its "all permissions").
  // Without it, a permission question in a non-TTY child process can hang.
  buildArgs: ({ prompt, sessionId, continueLast }) => {
    const args = ["run", "--auto"];
    if (sessionId) args.push("--session", sessionId); // -s <id>: continue specific session
    else if (continueLast) args.push("--continue");   // -c: continue most recent session
    args.push(prompt);
    return args;
  },

  // opencode manages sessions internally (`opencode session list` shows ids,
  // format "ses_..."). The parser scans stdout+stderr for the first id it can
  // find; if none appears, the --continue fallback above takes over.
  makeParser(cb) {
    const st = { tail: "", gotSession: false };
    const scan = (s) => {
      if (st.gotSession) return;
      st.tail = (st.tail + s).slice(-4000);
      const m = st.tail.match(/\bses_[A-Za-z0-9]{6,}\b/);
      if (m) {
        st.gotSession = true;
        cb.sessionId(m[0]);
      }
    };
    return {
      // Plain text output — streamed straight into the conversation.
      stdout: (chunk) => {
        const s = stripAnsi(chunk);
        scan(s);
        cb.text(s);
      },
      stderr: (chunk) => {
        const s = stripAnsi(chunk);
        scan(s);
        cb.log(s);
      },
      end: () => {},
    };
  },
};

// ---------------------------------------------------------------------------

const BACKENDS = { claude, codex, opencode };

module.exports = {
  WORKSPACE_ROOT,
  MAX_REPLAY_CHARS,
  get: (id) => BACKENDS[id] || null,
  ids: Object.keys(BACKENDS),
  list: () => Object.values(BACKENDS),
  preparePrompt,
  guardArgvPrompt,
  stripAnsi,
};
