// OpenCode nt adapter — TUI part (./tui entrypoint).
//
// The TUI creates no session until the first prompt is submitted, so a
// server-side bootstrap keyed on session.created would fire too late to show
// load errors before prompt entry. This part starts with the TUI itself: it
// runs `nt about` at startup (no session needed), shows the result — and any
// failure — immediately in the composer-top and home-footer lines, and on
// session.created attaches the cached context to the session as a passive
// instruction entry plus a resume:false synthetic notice. All behavior lives
// in tui-logic.ts; this shell only renders and wires events.
import * as fs from "node:fs";
import { createSignal } from "solid-js";
import { Plugin } from "@opencode/plugin/tui";
import * as logic from "./tui-logic.ts";

const LOADING_LINE = "Howdy from nt — display works; loading notebook context…";
const FAILURE_TOAST_MS = 30_000;

export default Plugin.define({
  id: "nt.tui",
  setup(context: any) {
    // Howdy log: unconditional ground truth that this part loaded, with
    // enough context to identify the binary, launch, and location.
    try {
      fs.appendFileSync(
        "/tmp/nt-howdy.log",
        `${new Date().toISOString()} [tui] exec=${process.execPath} ` +
          `argv=${JSON.stringify(process.argv)} ` +
          `dir=${context.location?.directory} app=${context.app?.version}\n`,
      );
    } catch {}

    const options = context.options ?? {};
    if (logic.tuiBootstrapDisabled(options)) return;

    const directory = context.location?.directory ??
      context.data?.location?.default?.()?.directory ?? process.cwd();

    // Forced display test: prove both channels unconditionally, before any
    // async work, with no env var or subprocess involved.
    const [summary, setSummary] = createSignal(LOADING_LINE);
    let state: Awaited<ReturnType<typeof logic.runStartupBootstrap>> | undefined;

    try {
      context.ui.toast.show({
        title: "Howdy from nt",
        message: "nt TUI part loaded — toast renders.",
        variant: "success",
        duration: 60_000,
      });
    } catch {
      // Toast is best-effort; the slot lines below are the primary channel.
    }

    // One line, always current: home footer and above the in-session composer.
    context.ui.slot({
      append: "home.footer.status",
      render: () => <text>{summary()}</text>,
    });
    context.ui.slot({
      prepend: "session.composer.top",
      render: () => <text>{summary()}</text>,
    });

    // Preload before prompt entry, so errors are visible from the start.
    void (async () => {
      try {
        state = await logic.runStartupBootstrap(options);
        setSummary(state.line);
        if (!state.success) {
          context.ui.toast.show({
            title: "nt",
            message: state.line,
            variant: "error",
            duration: FAILURE_TOAST_MS,
          });
        }
      } catch (error: any) {
        const line = `nt: notebook context unavailable — ${
          error?.message ?? error
        }`;
        state = { success: false, line, value: "", phrase: undefined, exitCode: 1, detail: "" };
        setSummary(line);
        context.ui.toast.show({
          title: "nt",
          message: line,
          variant: "error",
          duration: FAILURE_TOAST_MS,
        });
      }
    })();

    // First prompt: session.created fires; attach the cached context. If the
    // user beats the preload, the server part's grace-wait fallback covers it.
    const stop = context.data.on("session.created", (event: any) => {
      if (!logic.sessionMatches(event?.data, directory)) return;
      if (!state) return;
      void logic.attachToSession(context.client, event.data.sessionID, state)
        .catch((error: any) =>
          console.error(`[nt] session attach failed: ${error?.message ?? error}`)
        );
    });

    return () => stop?.();
  },
});
