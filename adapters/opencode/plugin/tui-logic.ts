// Testable logic for the OpenCode nt adapter's TUI part. The JSX shell in
// tui.tsx wires this to slots, toasts, and events; everything with behavior
// lives here so the harness in specs/ can drive it under Node.
import {
  NT_ABOUT_ENTRY_KEY,
  NTABOUT_TIMEOUT_EXIT_CODE,
  bootstrappedOutput,
  getTimeoutMs,
  magicPhraseFrom,
  magicSummaryTag,
  runNtAbout,
  summarizeNotebook,
  summarizeNotebookFailure,
  termsOption,
  withMagicPhrase,
} from "./shared.ts";

export function tuiBootstrapDisabled(options, env = process.env, argv = process.argv) {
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
// attach, with the optional test magic phrase folded into both.
export async function runStartupBootstrap(options, env = process.env, run = runNtAbout) {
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
  const phrase = magicPhraseFrom(options, env);
  const value = withMagicPhrase(
    bootstrappedOutput({
      success,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode,
      detail,
    }),
    phrase,
  );
  return {
    success,
    exitCode,
    detail,
    phrase,
    line: `${line}${magicSummaryTag(phrase)}`,
    value,
  };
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

// Attach the startup result to a newly created session: a passive instruction
// entry the model reads, plus a transcript notice that does not wake it.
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
      value: state.value,
    });
    await client.session.synthetic({
      sessionID,
      text: state.line,
      description: state.line,
      resume: false,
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
