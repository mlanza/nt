// @ts-nocheck
// OpenCode V2 server plugin: the second-brain adapter (server part).
//
// The plugin package has two parts; this one runs in the server:
//   * preload `nt about --seeded wide --rcfiles` into a new session as passive
//     context (an instruction entry, so it never queues a model turn);
//   * expand terms in every admitted prompt through `nt expand`;
//   * expose a `terms` tool backed by `nt about`;
//   * provide `/raw <prompt>` for input that must reach the model unchanged.
//
// The TUI part (tui.tsx) preloads nt about at TUI startup so the context and
// its load errors are visible before prompt entry; on session.created it
// writes the instruction entry itself. This part is the single writer of the
// transcript ◈ notice — one per session regardless of how many TUI tabs saw
// the event — and the fallback bootstrap for headless runs (opencode serve,
// SDK), waiting briefly (graceMs) for the TUI part's entry before spending
// its own subprocess run.
import {
  NT_ABOUT_ENTRY_KEY,
  NTABOUT_TIMEOUT_EXIT_CODE,
  bootstrappedOutput,
  buildBootstrapMessage,
  getTimeoutMs,
  launchedWithContinueFlag,
  launchedWithNoNtAboutFlag,
  noticeFromEntryValue,
  runNtAbout,
  runNtExpand,
  summarizeNotebook,
  summarizeNotebookFailure,
  termsOption,
  truncateTermsOutput,
  unique,
  withFinalBlankLine,
  withNoticeLine,
} from "./shared.ts";

const GRACE_POLL_MS = 100;
const GRACE_MS_DEFAULT = 600;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bootstrapDisabled(ctx) {
  if (ctx.options?.bootstrap === false) return true;
  if (ctx.options?.ntabout === false) return true;
  if (process.env.NTABOUT_NO_BOOTSTRAP) return true;
  if (launchedWithNoNtAboutFlag()) return true;
  if (launchedWithContinueFlag()) return true;
  return false;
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

  async function findEntry(sessionID) {
    const listed = await ctx.session.instructions.entry.list({ sessionID });
    const entries = listed?.data ?? listed;
    return Array.isArray(entries)
      ? entries.find((entry) => entry?.key === NT_ABOUT_ENTRY_KEY)
      : undefined;
  }

  // The server is the single writer of the transcript ◈ notice: the TUI part
  // only writes the instruction entry (and multiple tabs each see
  // session.created), so only this process can post the notice exactly once.
  // When the TUI part wrote the entry, its first line carries the summary.
  async function noticeFromExistingEntry(sessionID, entry) {
    const text = entry ? noticeFromEntryValue(entry.value) : "";
    if (text) await postBootstrapNotice(sessionID, text);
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

        // The TUI part of this plugin preloads nt about at TUI startup and
        // writes the entry on session.created — usually before this handler
        // can act. Wait briefly for that put before spending a subprocess
        // run; headless deployments pay a one-time graceMs delay instead.
        // Either way, the notice below is still ours alone to post.
        const graceMs = Number(ctx.options?.graceMs) > 0
          ? Number(ctx.options?.graceMs)
          : GRACE_MS_DEFAULT;
        const deadline = Date.now() + graceMs;
        let existing = await findEntry(sessionID);
        while (!existing && Date.now() < deadline) {
          await sleep(Math.min(GRACE_POLL_MS, Math.max(1, deadline - Date.now())));
          existing = await findEntry(sessionID);
        }
        if (existing) {
          await noticeFromExistingEntry(sessionID, existing);
          return;
        }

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

        const line = success
          ? summarizeNotebook(result.stdout)
          : summarizeNotebookFailure({
            exitCode,
            stderr: result.stderr,
            detail,
          });

        // First line of the value is the summary line, so a later handler
        // (or a headless restart) can recover the notice text from the entry.
        const value = withNoticeLine(
          line,
          bootstrappedOutput({
            success,
            stdout: result.stdout,
            stderr: result.stderr,
            exitCode,
            detail,
          }),
        );

        if (value) {
          await ctx.session.instructions.entry.put({
            sessionID,
            key: NT_ABOUT_ENTRY_KEY,
            value,
          });
        }

        await postBootstrapNotice(sessionID, line);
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
    if (!/\[\[[^\]\r\n]+\]\]/u.test(text)) return;

    try {
      const result = await runNtExpand(text, { timeoutMs: 10_000 });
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
