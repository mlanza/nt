import { truncateHead, type ExtensionAPI } from "@mariozechner/pi-coding-agent";
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { Box, Text } from "@earendil-works/pi-tui";
import * as path from "path";
import process from "node:process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "url";

const adapterDir = path.dirname(fileURLToPath(import.meta.url));
const ntScript = path.join(adapterDir, "..", "..", "bin", "nt");

export default function note(pi: ExtensionAPI) {
  pi.registerCommand("raw", {
    description: "Send a prompt unchanged, without nt expansion",
    handler: async (args, ctx) => {
      if (!args.trim()) {
        ctx.ui.notify("Usage: /raw <prompt>", "warning");
        return;
      }
      // Extension-authored input skips this adapter; template expansion is off.
      pi.sendUserMessage(args, {
        expandPromptTemplates: false,
        ...(ctx.isIdle() ? {} : { deliverAs: "steer" as const }),
      });
    },
  });

  pi.on("input", async (event) => {
    const text = event.text;
    if (!text?.trim()) return { action: "continue" };
    if (event.source === "extension") return { action: "continue" };
    // Conservative gate: retain escaped/fenced links for nt's existing handling.
    if (!/\[\[[^\]\r\n]+\]\]/u.test(text)) return { action: "continue" };

    try {
      // On Windows shebangs aren’t respected, so explicitly invoke the Deno script; elsewhere use the nt shim
      const isWin = process.platform === "win32";
      const cmd = isWin ? "deno" : "nt";
      const args = isWin
        ? [
          "run",
          "--allow-run",
          "--allow-read",
          "--allow-env",
          ntScript,
          "expand",
          text,
        ]
        : ["expand", text];
      const result = await pi.exec(cmd, args, { timeout: 10000 });
      if (result.code !== 0) {
        console.error(`[nt] expand failed: ${result.stderr}`);
        return { action: "continue" };
      }
      return { action: "transform", text: result.stdout || text };
    } catch (error) {
      console.error(`[nt] expand error: ${error}`);
      return { action: "continue" };
    }
  });

  installNtTermsTool(pi);
  installNtAboutBootstrap(pi);
}

export function installNtTermsTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: "terms",
    label: "nt about",
    description: "Look up terms from the Director's external notebook (Notes), not the current repository, by running nt about <term1> [<term2> ...]. Returns notebook pages explaining the requested concepts or skills. Output is limited to 2000 lines or 50KB.",
    promptSnippet: "Look up terms and skills from an external notebook",
    promptGuidelines: [
      "Use terms to explore unfamiliar terms, wikitags, or described headings when they matter to the current task. Request only useful terms not already seen; avoid flooding context.",
    ],
    parameters: Type.Object({
      terms: Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        description: "Notebook term names, without term brackets; keep multiword names as single strings.",
      }),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const terms = unique(params.terms.map((term) => term.trim()).filter(Boolean));
      if (!terms.length) throw new Error("Provide at least one non-empty notebook term.");
      const result = await runNtAbout(pi, ["--seeded", "wide", ...terms, "--rcfiles"], signal);
      const message = buildBootstrapMessage({
        success: result.code === 0,
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.code,
      });
      // A model may verify a page even when startup already supplied it.
      // Reuse only identical content on the active branch; changed or different
      // notebook output must remain visible and available to the model.
      const reusedBootstrap = result.code === 0 && ctx?.sessionManager.getBranch().some((entry) =>
        entry.type === "custom_message" && entry.customType === NTABOUT_MESSAGE_TYPE &&
        typeof entry.content === "string" &&
        trimOuterBlankLines(entry.content) === trimOuterBlankLines(message)
      );
      if (reusedBootstrap) {
        return {
          content: [{ type: "text" as const, text: `Already in startup context: ${terms.join(", ")}. The identical notebook content is present in the earlier nt-about-bootstrap message.` }],
          details: { terms, exitCode: result.code, reusedBootstrap: true },
          isError: false,
        };
      }
      const output = truncateHead(message);
      const text = withFinalBlankLine(output.content + (output.truncated
        ? "\n\n[Notebook output truncated at 2000 lines or 50KB. Request fewer terms to narrow the lookup.]"
        : ""));
      return {
        content: [{ type: "text" as const, text }],
        details: { terms, exitCode: result.code },
        isError: result.code !== 0,
      };
    },
    // The tool result owns this display; do not also send a custom message.
    renderCall() {
      return new Text("", 0, 0);
    },
    renderResult(result, options, theme, context) {
      if (result.details?.reusedBootstrap) {
        return new Text(theme.fg("dim", `[nt] Already in startup context: ${result.details.terms.join(", ")}`), 0, 0);
      }
      const content = result.content.filter((part) => part.type === "text")
        .map((part) => part.text).join("\n");
      return new Text(buildNtAboutMessageText(
        { content },
        { expanded: options.expanded, keyHint: context.keyHint },
        theme,
      ), 0, 0);
    },
  });
}

// Nt about bootstrap feature

const NTABOUT_MESSAGE_TYPE = "nt-about-bootstrap";
const NTABOUT_COLLAPSED_LINES_DEFAULT = 1;

function unique(items: string[]) {
  return [...new Set(items)];
}

function trimOuterBlankLines(text: string) {
  return String(text ?? "")
    .replace(/^(?:[\t ]*\r?\n)+/u, "")
    .replace(/(?:\r?\n[\t ]*)+$/u, "");
}

function withFinalBlankLine(text: string) {
  const trimmed = trimOuterBlankLines(text);
  return trimmed ? `${trimmed}\n\n` : "";
}

function launchedWithContinueFlag(argv = process.argv) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-c" || arg === "--continue") return true;
    if (arg.startsWith("--continue=")) return true;
  }
  return false;
}

function launchedWithNoNtAboutFlag(argv = process.argv) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  return args.includes("--no-ntabout");
}

function getCollapsedPreview(lines: string[], limit: number) {
  const safeLimit = Math.max(1, Math.floor(limit));
  const displayLines = lines.slice(0, safeLimit);
  const remaining = Math.max(0, lines.length - displayLines.length);
  return { displayLines, remaining };
}

function splitMessage(content: string) {
  const lines = trimOuterBlankLines(content).split(/\r?\n/);
  const summary = lines.shift() ?? "";
  const body = trimOuterBlankLines(lines.join("\n"));
  return { summary, body };
}

function buildNtAboutMessageText(
  message: { content?: string },
  options: {
    expanded: boolean;
    keyHint: (key: string, fallback: string) => string;
  },
  theme: { fg: (role: string, value: string) => string },
  collapsedLines = NTABOUT_COLLAPSED_LINES_DEFAULT,
) {
  const content = String(message?.content ?? "");
  const { summary, body } = splitMessage(content);
  const title = `${theme.fg("success", "[nt about]")} ${
    theme.fg("text", summary)
  }`;

  if (!body) return title;

  const bodyLines = body.split(/\r?\n/);
  const collapsedLimit = Math.max(1, Math.floor(collapsedLines));
  const { displayLines, remaining } = getCollapsedPreview(
    bodyLines,
    collapsedLimit,
  );

  if (!options.expanded && collapsedLimit <= 1) {
    const hint = options.keyHint("app.tools.expand", "expand");
    return `${title} ${
      theme.fg("dim", `... (${bodyLines.length} more lines, ${hint})`)
    }`;
  }

  if (options.expanded || remaining === 0) {
    return `${title}\n\n${theme.fg("text", body)}\n`;
  }

  const hint = options.keyHint("app.tools.expand", "expand");
  const lineHint = `${
    theme.fg("muted", `... (${remaining} more lines, ${hint})`)
  }`;
  const lines = displayLines.map((line) => theme.fg("text", line));
  lines[lines.length - 1] += ` ${lineHint}`;

  return `${title}\n\n${lines.join("\n")}`;
}

function renderNtAboutMessage(
  message: { content?: string },
  options: {
    expanded: boolean;
    keyHint: (key: string, fallback: string) => string;
    outputPad: number;
  },
  theme: {
    fg: (role: string, value: string) => string;
    bg: (role: string, value: string) => string;
  },
  collapsedLines = NTABOUT_COLLAPSED_LINES_DEFAULT,
) {
  const text = buildNtAboutMessageText(message, options, theme, collapsedLines);
  const box = new Box(
    options.outputPad,
    0,
    (line: string) => theme.bg("toolSuccessBg", line),
  );
  box.addChild(new Text(text, 0, 0));
  return box;
}

function buildBootstrapMessage(params: {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  detail?: string;
}) {
  const {
    success,
    stdout,
    stderr,
    exitCode,
    detail = "",
  } = params;
  const header = `${success ? "✅" : "❌"}${success ? "" : ` • exit code ${exitCode}`}`;
  const out = trimOuterBlankLines(stdout);
  const sections = [out ? `${header} ${out}` : header];
  if (detail) sections.push(detail);
  const err = trimOuterBlankLines(stderr);
  if (err) sections.push("", err);

  return sections.join("\n");
}

async function ntAboutCacheArgs() {
  const configPath = process.env.NOTE_CONFIG ?? path.join(homedir(), ".config", "nt", "config.toml");
  try {
    const config = await readFile(configPath, "utf8");
    const cache = config.match(/^\[cache\][^\r\n]*\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m)?.[1] ?? "";
    return /^\s*location\s*=\s*["']dotfile["']\s*(?:#.*)?$/m.test(cache) ? ["--dotfile"] : [];
  } catch {
    return [];
  }
}

async function runNtAbout(
  pi: ExtensionAPI,
  terms: string[],
  signal: AbortSignal | undefined,
  cwd?: string,
) {
  const args = [...terms, ...await ntAboutCacheArgs()];
  // Windows cannot directly spawn the nt batch shim or honor its shebang.
  if (process.platform === "win32") {
    return pi.exec("deno", [
      "run",
      "--allow-run",
      "--allow-read",
      "--allow-env",
      ntScript,
      "about",
      ...args,
    ], { signal, cwd });
  }
  return pi.exec("nt", ["about", ...args], { signal, cwd });
}

async function startupBootstrap(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  eventReason: string,
) {
  const hasExistingBootstrap = () => {
    const entries = ctx.sessionManager.getBranch();
    return Array.isArray(entries) && entries.some((entry) =>
      entry?.type === "custom_message" && entry?.customType === NTABOUT_MESSAGE_TYPE
    );
  };

  if (hasExistingBootstrap()) return;

  const continuedLaunch = launchedWithContinueFlag();
  const shouldRunBootstrap = eventReason === "new" ||
    (eventReason === "startup" && !continuedLaunch);
  if (!shouldRunBootstrap) return;

  const cwd = ctx.cwd || process.cwd();
  const timeoutSeconds = Number(process.env.NTABOUT_TIMEOUT);
  const timeoutMs = Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 &&
      timeoutSeconds * 1000 <= 2_147_483_647
    ? timeoutSeconds * 1000
    : 10_000;
  let exitCode = 0;
  let stdoutContent = "";
  let stderrContent = "";
  let success = true;
  let detail = "";
  const rawTerms = pi.getFlag("terms");
  const args = [
    "--seeded",
    "wide",
    ...(rawTerms === undefined ? [] : ["--terms", String(rawTerms)]),
    "--rcfiles",
  ];

  const timeoutController = new AbortController();
  const timeoutHandle = setTimeout(() => {
    timeoutController.abort(new Error(`nt about timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    const result = await runNtAbout(pi, args, timeoutController.signal, cwd);
    exitCode = result.code;
    stdoutContent = result.stdout ?? "";
    stderrContent = result.stderr ?? "";
    success = exitCode === 0;
  } catch (err) {
    exitCode = 1;
    stderrContent = err instanceof Error ? err.message : String(err);
    success = false;
  } finally {
    clearTimeout(timeoutHandle);
  }
  if (timeoutController.signal.aborted) {
    exitCode = 124;
    success = false;
    detail = `nt about timed out after ${timeoutMs / 1000} seconds (NTABOUT_TIMEOUT).`;
  }

  if (success && !stdoutContent.trim() && !stderrContent.trim()) return;
  if (hasExistingBootstrap()) return;

  const message = buildBootstrapMessage({
    success,
    stdout: stdoutContent,
    stderr: stderrContent,
    exitCode,
    detail,
  });

  // During startup-prompt's run preparation, append before the first request
  // rather than steering a second turn after the agent has already answered.
  pi.sendMessage({
    customType: NTABOUT_MESSAGE_TYPE,
    content: withFinalBlankLine(message),
    display: true,
  }, { triggerTurn: false });
}

export function installNtAboutBootstrap(pi: ExtensionAPI) {
  const bootstrapWork = new Map<string, Promise<void>>();
  let sessionReason = "startup";

  function ensureBootstrap(ctx: ExtensionContext) {
    if (sessionReason !== "startup" && sessionReason !== "new") return;
    const key = ctx.sessionManager.getSessionId();
    let work = bootstrapWork.get(key);
    if (!work) {
      work = startupBootstrap(pi, ctx, sessionReason);
      bootstrapWork.set(key, work);
    }
    return work;
  }

  pi.registerFlag("terms", {
    description: "JSON array of terms to prepend to .ntaboutrc bootstrap terms",
    type: "string",
  });

  pi.registerFlag("no-ntabout", {
    description: "Disable bootstrap from CLI terms and notebook sources",
    type: "boolean",
    default: false,
  });

  // Always render persisted messages, even when this launch skips bootstrap.
  pi.registerMessageRenderer(
    NTABOUT_MESSAGE_TYPE,
    (message: any, options: any, theme: any) => {
      const lines = Number.parseInt(
        String(process.env.NTABOUT_COLLAPSED_LINES ?? "").trim(),
        10,
      );
      return renderNtAboutMessage(
        message,
        options,
        theme,
        Number.isInteger(lines) && lines > 0
          ? lines
          : NTABOUT_COLLAPSED_LINES_DEFAULT,
      );
    },
  );

  if (launchedWithNoNtAboutFlag() || launchedWithContinueFlag()) return;

  pi.on("session_start", async (event, ctx) => {
    sessionReason = event.reason;
    await ensureBootstrap(ctx);
  });

  // CLI startup-prompt extensions can submit before this session_start handler.
  // Both paths share the same work, and the first model request waits for it.
  pi.on("before_agent_start", async (_event, ctx) => {
    await ensureBootstrap(ctx);
  });

  pi.on("session_shutdown", () => {
    bootstrapWork.clear();
  });
}
