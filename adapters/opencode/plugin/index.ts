// @ts-nocheck
// OpenCode V2 server plugin: the second-brain adapter.
//
// This mirrors adapters/pi/nt.ts:
//   * preload `nt about --seeded wide --rcfiles` into a new session as passive
//     context (an instruction entry, so it never queues a model turn);
//   * expand terms in every admitted prompt through `nt expand`;
//   * expose a `terms` tool backed by `nt about`;
//   * provide `/raw <prompt>` for input that must reach the model unchanged.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const adapterDir = path.dirname(fileURLToPath(import.meta.url));
const ntScript = path.join(adapterDir, "..", "..", "..", "bin", "nt");

const NT_ABOUT_ENTRY_KEY = "nt-about";
const NTABOUT_TIMEOUT_DEFAULT_MS = 10_000;
const NTABOUT_TIMEOUT_EXIT_CODE = 124;
const EXPAND_TIMEOUT_MS = 10_000;
const MAX_LINES = 2_000;
const MAX_BYTES = 50 * 1024;
const TERM_PATTERN = /\[\[[^\]\r\n]+\]\]/u;

const isWindows = process.platform === "win32";

function unique(items) {
  return [...new Set(items)];
}

function trimOuterBlankLines(text) {
  return String(text ?? "")
    .replace(/^(?:[\t ]*\r?\n)+/u, "")
    .replace(/(?:\r?\n[\t ]*)+$/u, "");
}

function withFinalBlankLine(text) {
  const trimmed = trimOuterBlankLines(text);
  return trimmed ? `${trimmed}\n\n` : "";
}

function buildBootstrapMessage(params) {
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
function truncateHead(content, options = {}) {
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

function truncateBootstrapOutput(text) {
  const output = truncateHead(text);
  return (
    output.content +
    (output.truncated
      ? "\n\n[nt about output truncated at 2000 lines or 50KB.]"
      : "")
  );
}

function truncateTermsOutput(text) {
  const output = truncateHead(text);
  return (
    output.content +
    (output.truncated
      ? "\n\n[Notebook output truncated at 2000 lines or 50KB. Request fewer terms to narrow the lookup.]"
      : "")
  );
}

function launchedWithContinueFlag(argv = process.argv) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  for (const arg of args) {
    if (arg === "-c" || arg === "--continue") return true;
    if (arg.startsWith("--continue=")) return true;
  }
  return false;
}

function launchedWithNoNtAboutFlag(argv = process.argv) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  return args.includes("--no-ntabout");
}

function timeoutMsFromValue(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 &&
      seconds * 1000 <= 2_147_483_647
    ? seconds * 1000
    : undefined;
}

function getTimeoutMs(env = process.env, option) {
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
async function runCommand(command, args, options = {}) {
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

async function runNtAbout(terms, options = {}) {
  const args = [...terms, ...await ntAboutCacheArgs()];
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

async function runNtExpand(text, options = {}) {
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

function termsOption(options) {
  const value = options?.terms;
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return JSON.stringify(value);
  return String(value);
}

function bootstrapDisabled(ctx) {
  if (ctx.options?.bootstrap === false) return true;
  if (ctx.options?.ntabout === false) return true;
  if (process.env.NTABOUT_NO_BOOTSTRAP) return true;
  if (launchedWithNoNtAboutFlag()) return true;
  if (launchedWithContinueFlag()) return true;
  return false;
}

function bootstrappedOutput(params) {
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

function formatBytes(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

// nt about emits one `# Page` heading per seeded page. A short list is more
// useful above the first prompt than a line/byte count alone.
function summarizeNotebook(stdout) {
  const text = trimOuterBlankLines(stdout);
  const pages = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /^#\s+(.+?)\s*$/u.exec(line);
    if (match) pages.push(match[1]);
  }

  const size = formatBytes(Buffer.byteLength(text, "utf-8"));
  if (!pages.length) return `nt: preloaded notebook context (${size}).`;

  const shown = pages.slice(0, 6);
  const more = pages.length > shown.length
    ? ` +${pages.length - shown.length} more`
    : "";
  return `nt: preloaded ${pages.length} notebook page${
    pages.length === 1 ? "" : "s"
  } — ${shown.join(", ")}${more} (${size}).`;
}

function summarizeNotebookFailure(params) {
  const { exitCode, stderr, detail = "" } = params;
  const first = trimOuterBlankLines(stderr).split(/\r?\n/u)[0];
  const reason = detail || `exit code ${exitCode}`;
  return `nt: notebook context unavailable — ${reason}${
    first ? `: ${first}` : ""
  }`;
}

export async function setup(ctx) {
  const registrations = [];
  const abort = new AbortController();

  const bootstrapped = new Set();
  const inflight = new Map();

  // A synthetic message is the one V2 surface that renders in the transcript
  // without being a user turn. `resume: false` keeps it from waking the model,
  // so it reads as a passive notice above the first prompt.
  async function postBootstrapNotice(sessionID, text) {
    if (typeof ctx.session.synthetic !== "function") return;
    try {
      await ctx.session.synthetic({
        sessionID,
        text,
        description: text,
        resume: false,
      });
    } catch (error) {
      console.error(`[nt] bootstrap notice failed: ${error}`);
    }
  }

  async function ensureBootstrap(sessionID, cwd) {
    if (bootstrapDisabled(ctx)) return;
    if (bootstrapped.has(sessionID)) return;
    if (inflight.has(sessionID)) return inflight.get(sessionID);

    const run = (async () => {
      try {
        // A resumed session already has history; never prepend bootstrap to it.
        const history = await ctx.session.context({ sessionID });
        if (Array.isArray(history) && history.length > 0) return;

        const existing = await ctx.session.instructions.entry.list({ sessionID });
        if (existing.some((entry) => entry.key === NT_ABOUT_ENTRY_KEY)) return;

        const rawTerms = termsOption(ctx.options);
        const args = [
          "--seeded",
          "wide",
          ...(rawTerms === undefined ? [] : ["--terms", rawTerms]),
          "--rcfiles",
        ];

        const timeoutMs = getTimeoutMs(process.env, ctx.options?.timeout);
        const result = await runNtAbout(args, {
          cwd,
          timeoutMs,
        });

        const success = result.code === 0 && !result.timedOut;
        const exitCode = result.timedOut
          ? NTABOUT_TIMEOUT_EXIT_CODE
          : result.code;
        const detail = result.timedOut
          ? `nt about timed out after ${
            timeoutMs / 1000
          } seconds (NTABOUT_TIMEOUT).`
          : "";

        const value = bootstrappedOutput({
          success,
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode,
          detail,
        });

        if (value) {
          await ctx.session.instructions.entry.put({
            sessionID,
            key: NT_ABOUT_ENTRY_KEY,
            value,
          });
        }

        await postBootstrapNotice(
          sessionID,
          success
            ? summarizeNotebook(result.stdout)
            : summarizeNotebookFailure({
              exitCode,
              stderr: result.stderr,
              detail,
            }),
        );
      } catch (error) {
        console.error(`[nt] about bootstrap failed: ${error}`);
      } finally {
        bootstrapped.add(sessionID);
      }
    })();

    inflight.set(sessionID, run);
    try {
      await run;
    } finally {
      inflight.delete(sessionID);
    }
  }

  // Expand every admitted prompt that mentions a term. `/raw` sets the
  // `ntRaw` admission marker, which opts the prompt out of expansion.
  registrations.push(await ctx.session.hook("prompt", async (event) => {
    const text = event.prompt?.text;
    if (!text?.trim()) return;

    await ensureBootstrap(event.sessionID, ctx.location.directory);

    if (event.metadata?.ntRaw === true) return;
    if (ctx.options?.expand === false) return;
    if (!TERM_PATTERN.test(text)) return;

    try {
      const result = await runNtExpand(text, { timeoutMs: EXPAND_TIMEOUT_MS });
      if (result.timedOut) {
        console.error("[nt] expand timed out");
        return;
      }
      if (result.code !== 0) {
        console.error(`[nt] expand failed: ${result.stderr}`);
        return;
      }
      if (result.stdout) event.prompt.text = result.stdout;
    } catch (error) {
      console.error(`[nt] expand error: ${error}`);
    }
  }));

  // /raw sends the prompt back through admission with no expansion.
  registrations.push(await ctx.command.transform((editor) => {
    editor.add({
      name: "raw",
      description: "Send a prompt unchanged, without nt expansion",
      execute: async ({ sessionID, prompt, delivery }) => {
        if (!prompt?.text?.trim()) return;
        await ctx.session.prompt({
          sessionID,
          text: prompt.text,
          files: prompt.files,
          agents: prompt.agents,
          skills: prompt.skills,
          metadata: { ntRaw: true },
          delivery,
        });
      },
    });
  }));

  registrations.push(await ctx.tool.transform((editor) => {
    editor.add({
      name: "terms",
      description:
        "Look up terms from the Director's external notebook (Notes), not the current repository, by running nt about <term1> [<term2> ...]. Returns notebook pages explaining the requested concepts or skills. Output is limited to 2000 lines or 50KB.",
      input: {
        type: "object",
        properties: {
          terms: {
            type: "array",
            items: { type: "string", minLength: 1 },
            minItems: 1,
            description:
              "Notebook term names, without term brackets; keep multiword names as single strings.",
          },
        },
        required: ["terms"],
        additionalProperties: false,
      },
      execute: async (input, context) => {
        const terms = unique(
          (Array.isArray(input?.terms) ? input.terms : [])
            .map((term) => String(term).trim())
            .filter(Boolean),
        );
        if (!terms.length) {
          throw new Error("Provide at least one non-empty notebook term.");
        }

        const result = await runNtAbout(
          ["--seeded", "wide", ...terms, "--rcfiles"],
          { cwd: ctx.location.directory, signal: context.signal },
        );
        const message = buildBootstrapMessage({
          success: result.code === 0 && !result.timedOut,
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.timedOut
            ? NTABOUT_TIMEOUT_EXIT_CODE
            : result.code,
        });
        const text = withFinalBlankLine(truncateTermsOutput(message));

        return {
          content: [{ type: "text", text }],
          metadata: { terms, exitCode: result.code },
        };
      },
    });
  }));

  // Preload bootstrap as soon as a top-level session is created. The prompt
  // hook above awaits the same promise, so the context is ready even if the
  // event arrives after the first prompt.
  void (async () => {
    try {
      for await (
        const event of ctx.event.subscribe({
          types: ["session.created"],
          signal: abort.signal,
        })
      ) {
        if (event.type !== "session.created") continue;
        const data = event.data;
        if (!data || data.parentID) continue;
        if (
          ctx.location.project?.id &&
          data.projectID &&
          data.projectID !== ctx.location.project.id
        ) {
          continue;
        }
        if (
          ctx.location.directory &&
          data.location?.directory &&
          data.location.directory !== ctx.location.directory
        ) {
          continue;
        }
        await ensureBootstrap(
          data.sessionID,
          data.location?.directory ?? ctx.location.directory,
        );
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        console.error(`[nt] event subscription error: ${error}`);
      }
    }
  })();

  return async () => {
    abort.abort();
    await Promise.allSettled(
      registrations.map((registration) => registration?.dispose?.()),
    );
  };
}

export default { id: "nt", setup };
