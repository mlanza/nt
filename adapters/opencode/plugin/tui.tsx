// OpenCode nt adapter — TUI part (./tui entrypoint).
//
// The TUI creates no session until the first prompt is submitted, so a
// server-side bootstrap keyed on session.created would fire too late to show
// load errors before prompt entry. This part starts with the TUI itself: it
// runs `nt about` at startup (no session needed), shows the result — and any
// failure — immediately in the composer-top and home-footer lines, and on
// session.created attaches the cached context to the session as a passive
// instruction entry whose first line is the summary. Display only: the
// transcript ◈ notice is posted by the server part alone (single writer), so
// multiple tabs cannot post duplicate notices. All behavior lives in
// shared.ts; this shell only renders and wires events.
import { createSignal } from "solid-js";
import { Plugin } from "@opencode/plugin/tui";
import * as logic from "./shared.ts";

const LOADING_LINE = "nt: loading notebook context…";

export default Plugin.define({
  id: "nt.tui",
  setup(context: any) {
    const options = context.options ?? {};
    if (logic.tuiBootstrapDisabled(options)) return;

    const directory = context.location?.directory ??
      context.data?.location?.default?.()?.directory ?? process.cwd();

    const [summary, setSummary] = createSignal(LOADING_LINE);
    let state: Awaited<ReturnType<typeof logic.runStartupBootstrap>> | undefined;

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
      } catch (error: any) {
        const line = `nt: notebook context unavailable — ${
          error?.message ?? error
        }`;
        state = { success: false, line, value: "", exitCode: 1, detail: "" };
        setSummary(line);
      }
      // Report the load before prompt entry, success or failure alike.
      if (state) {
        try {
          context.ui.toast.show(logic.bootstrapToast(state));
        } catch {
          // Best-effort: the summary lines below remain on screen.
        }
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
