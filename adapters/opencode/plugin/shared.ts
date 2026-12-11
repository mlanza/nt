// Shared helpers for the OpenCode nt adapter's server and TUI plugin parts.
// Both parts run in separate processes (server vs CLI) under Bun; this module
// is the single home for the logic they both need. It is plain TypeScript so
// the test harness can strip types and exercise it under Node.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const adapterDir = path.dirname(fileURLToPath(import.meta.url));
export const ntScript = path.join(adapterDir, "..", "..", "..", "bin", "nt");

export const NT_ABOUT_ENTRY_KEY = "nt-about";
export const NTABOUT_TIMEOUT_DEFAULT_MS = 10_000;
export const NTABOUT_TIMEOUT_EXIT_CODE = 124;
export const EXPAND_TIMEOUT_MS = 10_000;
export const MAX_LINES = 2_000;
export const MAX_BYTES = 50 * 1024;
export const TERM_PATTERN = /\[\[[^\]\r\n]+\]\]/u;

const isWindows = process.platform === "win32";

export function unique(items) {
  return [...new Set(items)];
}

export function trimOuterBlankLines(text) {
  return String(text ?? "")
    .replace(/^(?:[\t ]*\r?\n)+/u, "")
    .replace(/(?:\r?\n[\t ]*)+$/u, "");
}

export function withFinalBlankLine(text) {
  const trimmed = trimOuterBlankLines(text);
  return trimmed ? `${trimmed}\n\n` : "";
}

export function buildBootstrapMessage(params) {
  const { success, stdout, stderr, exitCode, detail = "" } = params;
  const header = `${success ? "✅" : "❌"}${success ? "" : ` • exit code ${exitCode}`}`;
  const out = trimOuterBlankLines(stdout);
  const sections = [out ? `${header} ${out}` : header];
  if (detail) sections.push(detail);
  const err = trimOuterBlankLines(stderr);
  if (err) sections.push("", err);

  return sections.join("\n");
}

function splitLinesForCounting(content) {
  if (content.length === 0) return [];
  const lines = content.split("\n");
  if (content.endsWith("\n")) lines.pop();
  return lines;
}

// Port of the Pi truncateHead helper (2000 lines / 50KB, whichever comes first).
export function truncateHead(content, options = {}) {
  const maxLines = options.maxLines ?? MAX_LINES;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const totalBytes = Buffer.byteLength(content, "utf-8");
  const lines = splitLinesForCounting(content);

  if (lines.length <= maxLines && totalBytes <= maxBytes) {
    return { content, truncated: false };
  }

  if (Buffer.byteLength(lines[0], "utf-8") > maxBytes) {
    return { content: "", truncated: true };
  }

  const kept = [];
  let bytes = 0;
  for (let i = 0; i < lines.length && i < maxLines; i += 1) {
    const line = lines[i];
    const lineBytes = Buffer.byteLength(line, "utf-8") + (i > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) break;
    kept.push(line);
    bytes += lineBytes;
  }

  return { content: kept.join("\n"), truncated: true };
}

export function truncateBootstrapOutput(text) {
  const output = truncateHead(text);
  return (
    output.content +
    (output.truncated
      ? "\n\n[nt about output truncated at 2000 lines or 50KB.]"
      : "")
  );
}

export function truncateTermsOutput(text) {
  const output = truncateHead(text);
  return (
    output.content +
    (output.truncated
      ? "\n\n[Notebook output truncated at 2000 lines or 50KB. Request fewer terms to narrow the lookup.]"
      : "")
  );
}

export function launchedWithContinueFlag(argv = process.argv) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  for (const arg of args) {
    if (arg === "-c" || arg === "--continue") return true;
    if (arg.startsWith("--continue=")) return true;
  }
  return false;
}

export function launchedWithNoNtAboutFlag(argv = process.argv) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  return args.includes("--no-ntabout");
}

export function timeoutMsFromValue(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 &&
      seconds * 1000 <= 2_147_483_647
    ? seconds * 1000
    : undefined;
}

export function getTimeoutMs(env = process.env, option) {
  // NTABOUT_TIMEOUT mirrors the Pi adapter; the plugin option is the OpenCode
  // equivalent for people who never launch through a shell.
  if (env.NTABOUT_TIMEOUT !== undefined && env.NTABOUT_TIMEOUT !== "") {
    return timeoutMsFromValue(env.NTABOUT_TIMEOUT) ?? NTABOUT_TIMEOUT_DEFAULT_MS;
  }
  return timeoutMsFromValue(option) ?? NTABOUT_TIMEOUT_DEFAULT_MS;
}

async function ntAboutCacheArgs(env = process.env) {
  const configPath = env.NOTE_CONFIG ??
    path.join(homedir(), ".config", "nt", "config.toml");
  try {
    const config = await readFile(configPath, "utf8");
    const cache = config.match(
      /^\[cache\][^\r\n]*\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m,
    )?.[1] ?? "";
    return /^\s*location\s*=\s*["']dotfile["']\s*(?:#.*)?$/m.test(cache)
      ? ["--dotfile"]
      : [];
  } catch {
    return [];
  }
}

// Resolve with captured output, even when the process is aborted by a timeout.
export async function runCommand(command, args, options = {}) {
  const { cwd, signal, timeoutMs } = options;
  const controller = new AbortController();
  let timedOut = false;

  const abortFromCaller = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", abortFromCaller, { once: true });
  }

  const timer = timeoutMs && timeoutMs > 0
    ? setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs)
    : undefined;

  try {
    const proc = Bun.spawn([command, ...args], {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      signal: controller.signal,
    });

    let stdout = "";
    let stderr = "";
    try {
      stdout = await new Response(proc.stdout).text();
    } catch {
      // An aborted process can close its pipe before the body is read.
    }
    try {
      stderr = await new Response(proc.stderr).text();
    } catch {
      // Same as above.
    }

    const code = await proc.exited;
    return { code, stdout, stderr, timedOut };
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", abortFromCaller);
  }
}

export async function runNtAbout(terms, options = {}) {
  const args = [...terms, ...await ntAboutCacheArgs(options.env)];
  // Windows cannot directly spawn the nt batch shim or honor its shebang.
  if (isWindows) {
    return runCommand("deno", [
      "run",
      "--allow-run",
      "--allow-read",
      "--allow-env",
      ntScript,
      "about",
      ...args,
    ], options);
  }
  return runCommand("nt", ["about", ...args], options);
}

export async function runNtExpand(text, options = {}) {
  if (isWindows) {
    return runCommand("deno", [
      "run",
      "--allow-run",
      "--allow-read",
      "--allow-env",
      ntScript,
      "expand",
      text,
    ], options);
  }
  return runCommand("nt", ["expand", text], options);
}

export function termsOption(options) {
  const value = options?.terms;
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return JSON.stringify(value);
  return String(value);
}

export function bootstrappedOutput(params) {
  const { success, stdout, stderr, exitCode, detail = "" } = params;
  if (success && !String(stdout ?? "").trim() && !String(stderr ?? "").trim()) {
    return "";
  }
  const message = buildBootstrapMessage({
    success,
    stdout: stdout ?? "",
    stderr: stderr ?? "",
    exitCode,
    detail,
  });
  return withFinalBlankLine(truncateBootstrapOutput(message));
}

// The transcript ◈ notice is posted by the server part alone — single writer,
// so multiple TUI tabs cannot each post a duplicate. The notice line travels
// inside the entry value as its first line, where the server finds it even
// when the TUI part wrote the entry.
export function withNoticeLine(line, content) {
  const trimmed = trimOuterBlankLines(content);
  return trimmed ? `${line}\n\n${trimmed}\n\n` : "";
}

export function noticeFromEntryValue(value) {
  return trimOuterBlankLines(String(value ?? "")).split(/\r?\n/u)[0] ?? "";
}

export function formatBytes(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

// nt about emits one `# Page` heading per seeded page. A short list is more
// useful above the first prompt than a line/byte count alone. Three names
// keeps the line single-row at typical composer widths.
export function summarizeNotebook(stdout) {
  const text = trimOuterBlankLines(stdout);
  const pages = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /^#\s+(.+?)\s*$/u.exec(line);
    if (match) pages.push(match[1]);
  }

  const size = formatBytes(Buffer.byteLength(text, "utf-8"));
  if (!pages.length) return `nt: preloaded notebook context (${size}).`;

  const shown = pages.slice(0, 3);
  const more = pages.length > shown.length
    ? ` +${pages.length - shown.length} more`
    : "";
  return `nt: preloaded ${pages.length} notebook page${
    pages.length === 1 ? "" : "s"
  } — ${shown.join(", ")}${more} (${size}).`;
}

export function summarizeNotebookFailure(params) {
  const { exitCode, stderr, detail = "" } = params;
  const first = trimOuterBlankLines(stderr).split(/\r?\n/u)[0];
  const reason = detail || `exit code ${exitCode}`;
  return `nt: notebook context unavailable — ${reason}${
    first ? `: ${first}` : ""
  }`;
}

// ─── TUI part (shared logic, rendered by tui.tsx) ─────────────────────────
//
// The JSX shell in tui.tsx wires these to slots, toasts, and events; the
// behavior lives here so the harness in specs/ can drive it under Node.

export function tuiBootstrapDisabled(
  options,
  env = process.env,
  argv = process.argv,
) {
  if (options?.bootstrap === false) return true;
  if (options?.ntabout === false) return true;
  if (env.NTABOUT_NO_BOOTSTRAP) return true;
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  if (args.includes("--no-ntabout")) return true;
  return false;
}

export function bootstrapArgs(options) {
  const rawTerms = termsOption(options);
  return [
    "--seeded",
    "wide",
    ...(rawTerms === undefined ? [] : ["--terms", rawTerms]),
    "--rcfiles",
  ];
}

// Run nt about at TUI startup (no session exists yet). Returns the one-line
// summary for on-screen display plus the full entry value for the session
// attach.
export async function runStartupBootstrap(
  options,
  env = process.env,
  run = runNtAbout,
) {
  const timeoutMs = getTimeoutMs(env, options?.timeout);
  const result = await run(bootstrapArgs(options), { timeoutMs, env });
  const success = result.code === 0 && !result.timedOut;
  const exitCode = result.timedOut ? NTABOUT_TIMEOUT_EXIT_CODE : result.code;
  const detail = result.timedOut
    ? `nt about timed out after ${timeoutMs / 1000} seconds (NTABOUT_TIMEOUT).`
    : "";
  const line = success
    ? summarizeNotebook(result.stdout)
    : summarizeNotebookFailure({ exitCode, stderr: result.stderr, detail });
  const value = bootstrappedOutput({
    success,
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode,
    detail,
  });
  return { success, exitCode, detail, line, value };
}

// Pi parity: the preload outcome is reported before prompt entry. Success
// toasts briefly; failure lingers long enough to be read and acted on.
export function bootstrapToast(state) {
  return state.success
    ? {
      title: "nt about",
      message: state.line,
      variant: "success",
      duration: 15_000,
    }
    : {
      title: "nt about failed",
      message: state.line,
      variant: "error",
      duration: 30_000,
    };
}

// Only bootstrap top-level sessions created for this TUI's directory.
export function sessionMatches(data, directory) {
  if (!data || !data.sessionID || data.parentID) return false;
  if (directory && data.location?.directory &&
      data.location.directory !== directory) {
    return false;
  }
  return true;
}

// Attach the startup result to a newly created session as a passive
// instruction entry whose first line is the summary. Display only: the
// transcript ◈ notice is the server part's job (single writer), so multiple
// TUI tabs cannot post duplicates.
export async function attachToSession(client, sessionID, state) {
  if (!state?.value) return { attached: false, reason: "no-value" };
  try {
    const listed = await client.session.instructions.entry.list({ sessionID });
    const entries = listed?.data ?? listed;
    if (Array.isArray(entries) &&
        entries.some((entry) => entry?.key === NT_ABOUT_ENTRY_KEY)) {
      return { attached: false, reason: "exists" };
    }
  } catch {
    // Best-effort check; the put below overwrites the same key harmlessly.
  }
  try {
    await client.session.instructions.entry.put({
      sessionID,
      key: NT_ABOUT_ENTRY_KEY,
      value: withNoticeLine(state.line, state.value),
    });
    return { attached: true };
  } catch (error) {
    return {
      attached: false,
      reason: "error",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}