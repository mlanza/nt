import { truncateHead, type ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { Box, Text } from "@earendil-works/pi-tui";
import { access, readFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import * as path from "path";
import os from "node:os";
import process from "node:process";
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
          "prompt",
          text,
        ]
        : ["prompt", text];
      const result = await pi.exec(cmd, args, { timeout: 10000 });
      if (result.code !== 0) {
        console.error(`[nt] prompt failed: ${result.stderr}`);
        return { action: "continue" };
      }
      return { action: "transform", text: result.stdout || text };
    } catch (error) {
      console.error(`[nt] prompt error: ${error}`);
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
      "Use terms to explore unfamiliar wikilinks, wikitags, or described headings when they matter to the current task. Request only useful terms not already seen; avoid flooding context.",
    ],
    parameters: Type.Object({
      terms: Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        description: "Notebook term names, without wikilink brackets; keep multiword names as single strings.",
      }),
    }),
    async execute(_toolCallId, params, signal) {
      const terms = unique(params.terms.map((term) => term.trim()).filter(Boolean));
      if (!terms.length) throw new Error("Provide at least one non-empty notebook term.");
      const result = await runNtAbout(pi, terms, signal);
      const message = buildBootstrapMessage({
        success: result.code === 0,
        terms,
        files: [],
        fileBodies: "",
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.code,
      });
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

async function existsFile(filePath: string) {
  try {
    await access(filePath, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function unique(items: string[]) {
  return [...new Set(items)];
}

function toHomeTilde(filePath: string) {
  const home = path.resolve(os.homedir());
  const resolved = path.resolve(filePath);
  if (resolved === home) return "~";
  if (resolved.startsWith(`${home}${path.sep}`)) {
    return `~${resolved.slice(home.length)}`;
  }
  return resolved;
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

function parseTerms(raw: string) {
  return trimOuterBlankLines(raw)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseCliTerms(raw: unknown): string[] {
  if (raw === undefined) return [];
  const message = '--terms must be a JSON array of strings (e.g. ["What","Not"]).';
  if (typeof raw !== "string") throw new Error(message);
  let terms: unknown;
  try {
    terms = JSON.parse(raw);
  } catch {
    throw new Error(message);
  }
  if (!Array.isArray(terms) || !terms.every((term) => typeof term === "string")) {
    throw new Error(message);
  }
  return terms.map((term) => term.trim()).filter(Boolean);
}

function getAncestorDirs(cwd: string) {
  const roots: string[] = [];
  let current = path.resolve(cwd);

  while (true) {
    roots.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return roots;
}

function candidateConfigPaths(cwd: string) {
  const home = path.resolve(os.homedir());
  const candidates = getAncestorDirs(cwd).map((dir) =>
    path.join(dir, ".ntaboutrc")
  );
  candidates.push(path.join(home, ".ntaboutrc"));
  return unique(candidates.map((filePath) => path.resolve(filePath)));
}

async function locateConfigs(cwd: string) {
  const candidates = candidateConfigPaths(cwd);
  const files: { path: string; exists: boolean; raw: string }[] = [];

  for (const filePath of candidates) {
    const exists = await existsFile(filePath);
    const raw = exists ? await readFile(filePath, "utf8") : "";
    files.push({ path: filePath, exists, raw });
  }

  const configs = files.filter((file) => file.exists).map((file) => ({
    path: file.path,
    raw: file.raw,
  }));
  return { candidates, files, configs };
}

function collectTerms(configs: { path: string; raw: string }[]) {
  const seen = new Set<string>();
  const orderedTerms: string[] = [];

  for (const config of configs) {
    for (const term of parseTerms(config.raw)) {
      if (seen.has(term)) continue;
      seen.add(term);
      orderedTerms.push(term);
    }
  }

  return orderedTerms;
}

function formatFileList(files: { path: string }[]) {
  return files.map((file) => `✅ ${toHomeTilde(file.path)}`).join("\n");
}

function formatFileBodies(configs: { raw: string }[]) {
  return configs.map((config) => trimOuterBlankLines(config.raw)).filter(
    Boolean,
  ).join("\n\n");
}

function formatPromptSection(stdout: string, stderr: string) {
  const out = trimOuterBlankLines(stdout);
  const err = trimOuterBlankLines(stderr);
  return [out, err].filter(Boolean).join("\n\n");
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
  terms: string[];
  files: { path: string }[];
  fileBodies: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  detail?: string;
}) {
  const {
    success,
    terms,
    files,
    fileBodies,
    stdout,
    stderr,
    exitCode,
    detail = "",
  } = params;
  const header = `${success ? "✅" : "❌"}${
    terms.length
      ? ` ${terms.map((term) => (term.includes(" ") ? JSON.stringify(term) : term)).join(" ")}`
      : ""
  }${success ? "" : ` • exit code ${exitCode}`}`;
  const sections = [header];
  if (detail) sections.push(detail);

  const fileList = formatFileList(files);
  if (fileList) sections.push(fileList);

  if (fileBodies) sections.push("", fileBodies);

  const output = formatPromptSection(stdout, stderr);
  if (output) sections.push("", "↓↓↓", "", output);

  return sections.join("\n");
}

async function runNtAbout(
  pi: ExtensionAPI,
  terms: string[],
  signal: AbortSignal | undefined,
) {
  // Windows cannot directly spawn the nt batch shim or honor its shebang.
  if (process.platform === "win32") {
    return pi.exec("deno", [
      "run",
      "--allow-run",
      "--allow-read",
      "--allow-env",
      ntScript,
      "about",
      ...terms,
    ], { signal });
  }
  return pi.exec("nt", ["about", ...terms], { signal });
}

async function runFolders(pi: ExtensionAPI, cwd: string, timeout: number) {
  const binDir = path.join(adapterDir, "..", "..", "bin");
  const result = process.platform === "win32"
    ? await pi.exec("pwsh", ["-NoProfile", "-File", path.join(binDir, "folders.ps1")], { cwd, timeout, maxBuffer: 50 * 1024 })
    : await pi.exec(path.join(binDir, "folders"), [], { cwd, timeout, maxBuffer: 50 * 1024 });
  if (result.code !== 0 || result.killed || result.truncated) {
    throw new Error(`folders failed (exit code ${result.code}): ${result.stderr || "terminated or incomplete output"}`);
  }
  return result.stdout;
}

async function startupBootstrap(
  pi: ExtensionAPI,
  ctx: { cwd?: string },
  eventReason: string,
) {
  const continuedLaunch = launchedWithContinueFlag();
  const shouldRunBootstrap = eventReason === "new" ||
    (eventReason === "startup" && !continuedLaunch);
  if (!shouldRunBootstrap) return;

  const cwd = ctx.cwd || process.cwd();
  const configResult = await locateConfigs(cwd);
  const configs = configResult.configs;

  const timeoutSeconds = Number(process.env.NTABOUT_TIMEOUT);
  const timeoutMs = Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 &&
      timeoutSeconds * 1000 <= 2_147_483_647
    ? timeoutSeconds * 1000
    : 10_000;
  let exitCode = 0;
  let stdoutContent = "";
  let stderrContent = "";
  let success = true;
  let terms: string[] = [];
  let fileBodies = "";
  let files: { path: string }[] = [];
  let detail = "";

  try {
    files = configResult.files.filter((file) => file.exists);

    const cliTerms = parseCliTerms(pi.getFlag("terms"));
    let folderOutput = "";
    if (pi.getFlag("folders") === true) {
      try {
        folderOutput = await runFolders(pi, cwd, timeoutMs);
      } catch (err) {
        detail = `⚠ ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    // Keep the first occurrence across sources; never sort the terms.
    terms = unique([...cliTerms, ...collectTerms(configs), ...parseTerms(folderOutput)]);
    fileBodies = [formatFileBodies(configs), folderOutput.trim()
      ? `# folders\n${trimOuterBlankLines(folderOutput)}`
      : ""].filter(Boolean).join("\n\n");
    if (configs.length === 0 && terms.length === 0 && !detail) return;

    if (terms.length === 0) {
      success = false;
      detail = [detail, "No non-empty bootstrap terms were found."].filter(Boolean).join("\n");
      exitCode = 1;
    } else {
      const timeoutController = new AbortController();
      const timeoutHandle = setTimeout(() => {
        timeoutController.abort(
          new Error(`nt about timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);

      try {
        const execResult = await runNtAbout(
          pi,
          terms,
          timeoutController.signal,
        );
        exitCode =
          (execResult as { code?: number; exitCode?: number }).code ??
            (execResult as { exitCode?: number }).exitCode ?? 0;
        stdoutContent = (execResult as { stdout?: string }).stdout ?? "";
        stderrContent = (execResult as { stderr?: string }).stderr ?? "";
        // exec may return a termination code rather than throw on abort.
        if (timeoutController.signal.aborted) {
          exitCode = 124;
          detail = `nt about timed out after ${timeoutMs / 1000} seconds (NTABOUT_TIMEOUT).`;
        }
        success = exitCode === 0;
      } catch (err) {
        const errorText = err instanceof Error ? err.message : String(err);
        const wasTimeout = timeoutController.signal.aborted;
        exitCode = wasTimeout ? 124 : 1;
        if (wasTimeout) {
          detail = `nt about timed out after ${timeoutMs / 1000} seconds (NTABOUT_TIMEOUT).`;
        } else {
          stderrContent = errorText;
        }
        success = false;
      } finally {
        clearTimeout(timeoutHandle);
      }
    }
  } catch (err) {
    const errorText = err instanceof Error ? err.message : String(err);
    success = false;
    exitCode = 1;
    detail = detail || errorText;
    stderrContent = stderrContent || errorText;
  }

  const message = buildBootstrapMessage({
    success,
    terms,
    files,
    fileBodies,
    stdout: stdoutContent,
    stderr: stderrContent,
    exitCode,
    detail,
  });

  await pi.sendMessage({
    customType: NTABOUT_MESSAGE_TYPE,
    content: withFinalBlankLine(message),
    display: true,
  });
}

export function installNtAboutBootstrap(pi: ExtensionAPI) {
  pi.registerFlag("terms", {
    description: "JSON array of terms to prepend to .ntaboutrc bootstrap terms",
    type: "string",
  });

  pi.registerFlag("folders", {
    description: "Include folder terms in startup bootstrap",
    type: "boolean",
    default: false,
  });

  pi.registerFlag("no-ntabout", {
    description: "Disable bootstrap from CLI terms, .ntaboutrc files, and folders",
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

  pi.on("session_start", async (event: any, ctx: any) => {
    await startupBootstrap(pi, ctx, event.reason);
  });
}
