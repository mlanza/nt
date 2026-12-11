import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const pluginDir = new URL("../adapters/opencode/plugin/", import.meta.url);
const indexUrl = new URL("index.ts", pluginDir);
const sharedUrl = new URL("shared.ts", pluginDir);

// Strip types from a plugin module and stage it in dir under name, pinning
// import.meta.url to the original file (adapter-relative paths resolve as in
// production) and rewriting relative .ts imports to their staged .mjs.
async function stage(dir, name, url, { platform } = {}) {
  let source = await readFile(url, "utf8");
  source = source
    .replaceAll("import.meta.url", JSON.stringify(url.href))
    .replaceAll('"./shared.ts"', '"./shared.mjs"');
  if (platform) {
    source = source.replaceAll("process.platform", JSON.stringify(platform));
  }
  const file = path.join(dir, name);
  await writeFile(file, stripTypeScriptTypes(source), "utf8");
  return file;
}

function stream(text) {
  return new Response(text).body;
}

function makeSpawn(handler, calls) {
  return (argv, options = {}) => {
    calls.push({ argv, options });
    const result = handler(argv, options) ?? {};
    const code = result.code ?? 0;
    let settle;
    const exited = new Promise((resolve) => {
      settle = resolve;
    });
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      settle(code);
    };

    if (result.hang) {
      if (options.signal?.aborted) finish();
      else {
        options.signal?.addEventListener("abort", finish, { once: true });
      }
    } else {
      finish();
    }

    return {
      stdout: stream(result.stdout ?? ""),
      stderr: stream(result.stderr ?? ""),
      exited,
      get exitCode() {
        return code;
      },
      kill: finish,
    };
  };
}

function defaultHandler(argv) {
  const expandIndex = argv.indexOf("expand");
  if (expandIndex >= 0) {
    return { stdout: `expanded:${argv[expandIndex + 1]}` };
  }
  if (argv.includes("about")) {
    return { stdout: "Notebook context" };
  }
  return { code: 1, stderr: `unexpected command: ${argv.join(" ")}` };
}

async function waitFor(predicate, label = "condition") {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function fixture({
  terms,
  options = {},
  history = [],
  entries = [],
  listImpl,
  spawn = defaultHandler,
  platform = process.platform,
  config,
} = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "nt-opencode-"));
  await stage(dir, "shared.mjs", sharedUrl, { platform });
  await stage(dir, "index.mjs", indexUrl);
  const mod = await import(pathToFileURL(path.join(dir, "index.mjs")).href);

  const calls = [];
  const hooks = new Map();
  const commands = new Map();
  const tools = new Map();
  const prompts = [];
  const puts = [];
  const synthetics = [];
  const queue = [];
  const listeners = [];
  const subscriptions = [];

  globalThis.Bun = { spawn: makeSpawn(spawn, calls) };

  const ctx = {
    app: { name: "opencode", version: "2.5.1", channel: "test" },
    location: {
      directory: process.cwd(),
      project: {
        id: "project-1",
        directory: process.cwd(),
        canonical: process.cwd(),
      },
    },
    options: {
      // Tiny grace window keeps tests fast; production defaults to 600ms.
      graceMs: 1,
      ...(terms === undefined ? {} : { terms }),
      ...options,
    },
    session: {
      hook: async (name, callback) => {
        hooks.set(name, callback);
        return { dispose: async () => {} };
      },
      context: async () => history,
      instructions: {
        entry: {
          list: async () => (listImpl ? listImpl() : entries),
          put: async (input) => {
            puts.push(input);
            entries.push({ key: input.key, value: input.value });
          },
        },
      },
      prompt: async (input) => {
        prompts.push(input);
      },
      synthetic: async (input) => {
        synthetics.push(input);
      },
    },
    command: {
      transform: async (callback) => {
        callback({
          add: (definition) => commands.set(definition.name, definition),
        });
        return { dispose: async () => {} };
      },
    },
    tool: {
      transform: async (callback) => {
        callback({
          add: (definition) => tools.set(definition.name, definition),
        });
        return { dispose: async () => {} };
      },
    },
    event: {
      subscribe: (subscribeOptions) => {
        subscriptions.push(subscribeOptions);
        const signal = subscribeOptions?.signal;
        return {
          async *[Symbol.asyncIterator]() {
            while (!signal?.aborted) {
              if (!queue.length) {
                await new Promise((resolve) => listeners.push(resolve));
                continue;
              }
              yield queue.shift();
            }
          },
        };
      },
    },
  };

  const previousNoBootstrap = process.env.NTABOUT_NO_BOOTSTRAP;
  const previousTimeout = process.env.NTABOUT_TIMEOUT;
  const previousConfig = process.env.NOTE_CONFIG;
  delete process.env.NTABOUT_NO_BOOTSTRAP;
  delete process.env.NTABOUT_TIMEOUT;
  if (config === undefined) delete process.env.NOTE_CONFIG;
  else process.env.NOTE_CONFIG = config;

  const cleanup = await mod.setup(ctx);

  function emit(event) {
    queue.push(event);
    for (const resolve of listeners.splice(0)) resolve();
  }

  return {
    hooks,
    commands,
    tools,
    calls,
    prompts,
    puts,
    synthetics,
    entries,
    subscriptions,
    emit,
    dir,
    async prompt(text, metadata = {}) {
      const event = {
        sessionID: "session-1",
        prompt: { text },
        metadata,
        delivery: "steer",
      };
      await hooks.get("prompt")(event);
      return event;
    },
    async close() {
      await cleanup();
      await rm(dir, { recursive: true, force: true });
      if (previousNoBootstrap === undefined) {
        delete process.env.NTABOUT_NO_BOOTSTRAP;
      } else process.env.NTABOUT_NO_BOOTSTRAP = previousNoBootstrap;
      if (previousTimeout === undefined) delete process.env.NTABOUT_TIMEOUT;
      else process.env.NTABOUT_TIMEOUT = previousTimeout;
      if (previousConfig === undefined) delete process.env.NOTE_CONFIG;
      else process.env.NOTE_CONFIG = previousConfig;
    },
  };
}

test("prompt hook expands wikilinks after bootstrapping context", async () => {
  const f = await fixture();
  try {
    const event = await f.prompt("See [[Foo]]");
    assert.equal(event.prompt.text, "expanded:See [[Foo]]");

    const about = f.calls.find((call) => call.argv.includes("about"));
    assert.ok(about);
    assert.deepEqual(about.argv.slice(about.argv.indexOf("about") + 1), [
      "--seeded",
      "wide",
      "--rcfiles",
    ]);

    const expand = f.calls.find((call) => call.argv.includes("expand"));
    assert.ok(expand);
    assert.deepEqual(expand.argv.slice(expand.argv.indexOf("expand") + 1), [
      "See [[Foo]]",
    ]);

    assert.equal(f.puts.length, 1);
    assert.equal(f.puts[0].key, "nt-about");
    // The entry value leads with the notice line; the content follows it.
    assert.match(
      f.puts[0].value,
      /^nt: preloaded notebook context \(\d+ B\)\.\n\n✅ Notebook context\n\n$/,
    );

    assert.equal(f.synthetics.length, 1);
    assert.equal(f.synthetics[0].sessionID, "session-1");
    assert.equal(f.synthetics[0].resume, false);
    assert.match(f.synthetics[0].description, /^nt: preloaded notebook context/);
  } finally {
    await f.close();
  }
});

test("bootstrap notice names the pages it loaded", async () => {
  const f = await fixture({
    spawn: (argv) => {
      if (argv.includes("about")) {
        return { stdout: "# Coding\nrules\n# Atomic\nnotes\n" };
      }
      return defaultHandler(argv);
    },
  });
  try {
    await f.prompt("[[Coding]]");
    assert.equal(f.synthetics.length, 1);
    assert.match(
      f.synthetics[0].description,
      /^nt: preloaded 2 notebook pages — Coding, Atomic \(\d+ B\)\.$/,
    );
  } finally {
    await f.close();
  }
});

test("prompts without wikilinks still bootstrap but do not expand", async () => {
  const f = await fixture();
  try {
    const event = await f.prompt("plain prompt");
    assert.equal(event.prompt.text, "plain prompt");
    assert.equal(f.calls.filter((call) => call.argv.includes("expand")).length, 0);
    assert.equal(f.puts.length, 1);
  } finally {
    await f.close();
  }
});

test("raw resubmits the prompt unchanged with the ntRaw marker", async () => {
  const f = await fixture();
  try {
    const raw = f.commands.get("raw");
    assert.ok(raw);

    await raw.execute({
      sessionID: "session-1",
      prompt: { text: "Send [[Foo]] unchanged" },
      delivery: "steer",
    });

    assert.equal(f.prompts.length, 1);
    assert.deepEqual(f.prompts[0], {
      sessionID: "session-1",
      text: "Send [[Foo]] unchanged",
      files: undefined,
      agents: undefined,
      skills: undefined,
      metadata: { ntRaw: true },
      delivery: "steer",
    });

    const event = await f.prompt("Send [[Foo]] unchanged", { ntRaw: true });
    assert.equal(event.prompt.text, "Send [[Foo]] unchanged");
    assert.equal(f.calls.filter((call) => call.argv.includes("expand")).length, 0);
    assert.equal(f.puts.length, 1);
  } finally {
    await f.close();
  }
});

test("terms tool requests wide seeded about with rcfiles", async () => {
  const f = await fixture();
  try {
    const tool = f.tools.get("terms");
    assert.ok(tool);
    const result = await tool.execute(
      { terms: ["Two words", "What", "Two words"] },
      { signal: new AbortController().signal },
    );

    const call = f.calls.find((entry) => entry.argv.includes("about"));
    assert.deepEqual(call.argv.slice(call.argv.indexOf("about") + 1), [
      "--seeded",
      "wide",
      "Two words",
      "What",
      "--rcfiles",
    ]);
    assert.deepEqual(result.metadata.terms, ["Two words", "What"]);
    assert.match(result.content[0].text, /^✅ Notebook context\n\n$/);
  } finally {
    await f.close();
  }
});

test("terms tool reports failures without hiding stdout", async () => {
  const f = await fixture({
    spawn: (argv) => {
      if (argv.includes("about")) {
        return { code: 1, stdout: "partial", stderr: "boom" };
      }
      return defaultHandler(argv);
    },
  });
  try {
    const result = await f.tools.get("terms").execute(
      { terms: ["Coding"] },
      { signal: new AbortController().signal },
    );
    assert.match(result.content[0].text, /^❌ • exit code 1 partial\n\nboom\n\n$/);
    assert.equal(result.metadata.exitCode, 1);
  } finally {
    await f.close();
  }
});

test("omitted plugin terms request only wide seeded output", async () => {
  const f = await fixture();
  try {
    await f.prompt("[[Foo]]");
    const call = f.calls.find((entry) => entry.argv.includes("about"));
    assert.deepEqual(call.argv.slice(call.argv.indexOf("about") + 1), [
      "--seeded",
      "wide",
      "--rcfiles",
    ]);
  } finally {
    await f.close();
  }
});

test("plugin terms and dotfile cache add the expected arguments", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "nt-opencode-"));
  const config = path.join(dir, "config.toml");
  await writeFile(config, '[cache]\nlocation = "dotfile"\n', "utf8");
  const f = await fixture({ terms: '["Two words"]', config });
  try {
    await f.prompt("[[Foo]]");
    await f.tools.get("terms").execute(
      { terms: ["Coding"] },
      { signal: new AbortController().signal },
    );
    const aboutCalls = f.calls.filter((entry) => entry.argv.includes("about"));
    assert.equal(aboutCalls.length, 2);
    for (const call of aboutCalls) assert.ok(call.argv.includes("--dotfile"));
    const bootstrap = aboutCalls[0];
    assert.deepEqual(bootstrap.argv.slice(bootstrap.argv.indexOf("about") + 1), [
      "--seeded",
      "wide",
      "--terms",
      '["Two words"]',
      "--rcfiles",
      "--dotfile",
    ]);
  } finally {
    await f.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("resumed sessions and disabled bootstrap skip nt about", async () => {
  for (const config of [
    { history: [{ role: "user", text: "old" }] },
    { options: { bootstrap: false } },
  ]) {
    const f = await fixture(config);
    try {
      await f.prompt("[[Foo]]");
      assert.equal(
        f.calls.filter((call) => call.argv.includes("about")).length,
        0,
      );
      assert.equal(f.puts.length, 0);
      assert.equal(f.synthetics.length, 0);
    } finally {
      await f.close();
    }
  }

  // An entry the TUI part already wrote: no second run or put, but the
  // transcript notice is still the server's alone to post — from the
  // entry's first line, exactly once.
  const attached = await fixture({
    entries: [{
      key: "nt-about",
      value: "nt: preloaded 1 page\n\n✅ the page",
    }],
  });
  try {
    await attached.prompt("[[Foo]]");
    assert.equal(
      attached.calls.filter((call) => call.argv.includes("about")).length,
      0,
    );
    assert.equal(attached.puts.length, 0);
    assert.equal(attached.synthetics.length, 1);
    assert.equal(attached.synthetics[0].text, "nt: preloaded 1 page");
  } finally {
    await attached.close();
  }

  const f = await fixture();
  try {
    process.env.NTABOUT_NO_BOOTSTRAP = "1";
    await f.prompt("[[Foo]]");
    assert.equal(f.calls.filter((call) => call.argv.includes("about")).length, 0);
    assert.equal(f.synthetics.length, 0);
  } finally {
    await f.close();
  }
});

test("NTABOUT_TIMEOUT aborts bootstrap and records exit code 124", async () => {
  const f = await fixture({
    spawn: (argv) => {
      if (argv.includes("about")) return { hang: true };
      return defaultHandler(argv);
    },
  });
  try {
    process.env.NTABOUT_TIMEOUT = "0.05";
    await f.prompt("[[Foo]]");
    assert.equal(f.puts.length, 1);
    // The value leads with the notice line; the failure detail follows it.
    assert.match(
      f.puts[0].value,
      /^nt: notebook context unavailable — nt about timed out after 0\.05 seconds/,
    );
    assert.match(f.puts[0].value, /❌ • exit code 124/);
    assert.match(f.puts[0].value, /timed out after 0\.05 seconds/);
    assert.equal(f.synthetics.length, 1);
    assert.match(
      f.synthetics[0].description,
      /^nt: notebook context unavailable — nt about timed out after 0\.05 seconds/,
    );
  } finally {
    await f.close();
  }
});

test("plugin timeout option aborts bootstrap when the env var is absent", async () => {
  const f = await fixture({
    options: { timeout: 0.05 },
    spawn: (argv) => {
      if (argv.includes("about")) return { hang: true };
      return defaultHandler(argv);
    },
  });
  try {
    await f.prompt("[[Foo]]");
    assert.equal(f.puts.length, 1);
    assert.match(
      f.puts[0].value,
      /^nt: notebook context unavailable — nt about timed out after 0\.05 seconds/,
    );
    assert.match(f.puts[0].value, /❌ • exit code 124/);
    assert.match(f.puts[0].value, /timed out after 0\.05 seconds/);
  } finally {
    await f.close();
  }
});

test("session.created bootstraps top-level sessions from this project only", async () => {
  const f = await fixture();
  try {
    const matching = {
      type: "session.created",
      data: {
        sessionID: "session-2",
        projectID: "project-1",
        location: { directory: process.cwd() },
      },
    };
    f.emit({
      type: "session.created",
      data: {
        sessionID: "child",
        projectID: "project-1",
        location: { directory: process.cwd() },
        parentID: "session-2",
      },
    });
    f.emit({
      type: "session.created",
      data: {
        sessionID: "other",
        projectID: "project-2",
        location: { directory: process.cwd() },
      },
    });
    f.emit(matching);

    await waitFor(() => f.puts.length > 0, "bootstrap entry");
    assert.equal(f.puts[0].sessionID, "session-2");
    assert.equal(
      f.calls.filter((call) => call.argv.includes("about")).length,
      1,
    );
  } finally {
    await f.close();
  }
});

test("Windows invokes deno with the nt script", async () => {
  const f = await fixture({ platform: "win32" });
  try {
    await f.prompt("[[Foo]]");
    const bootstrap = f.calls.find((entry) => entry.argv.includes("about"));
    assert.equal(bootstrap.argv[0], "deno");
    assert.deepEqual(bootstrap.argv.slice(1, 5), [
      "run",
      "--allow-run",
      "--allow-read",
      "--allow-env",
    ]);
    assert.ok(bootstrap.argv[5].endsWith("/bin/nt"));
    assert.ok(bootstrap.argv.includes("about"));
  } finally {
    await f.close();
  }
});

test("server posts one notice derived from the TUI part's entry", async () => {
  const noticeLine = "nt: preloaded 2 notebook pages — You, Director (64 B).";
  const entryValue = `${noticeLine}\n\n✅ # You\nrules\n# Director\nwants\n\n`;
  let tuiWritten = false;
  const f = await fixture({
    options: { graceMs: 300 },
    listImpl: async () =>
      (tuiWritten ? [{ key: "nt-about", value: entryValue }] : []),
  });
  const timer = setTimeout(() => {
    tuiWritten = true;
  }, 50);
  try {
    await f.prompt("[[Foo]]");
    // The TUI part won the race: no subprocess run, no second entry put.
    assert.equal(
      f.calls.filter((call) => call.argv.includes("about")).length,
      0,
    );
    assert.equal(f.puts.length, 0);
    // Single writer: the server alone posts the notice, from the entry's
    // first line, exactly once — extra tabs and later prompts add none.
    assert.equal(f.synthetics.length, 1);
    assert.equal(f.synthetics[0].text, noticeLine);
    assert.equal(f.synthetics[0].resume, false);
    await f.prompt("[[Foo]] again");
    assert.equal(f.synthetics.length, 1);
  } finally {
    clearTimeout(timer);
    await f.close();
  }
});

// TUI-part logic (now folded into shared.ts): staged the same way, driven
// with an injected run so no subprocess or Bun global is needed.

async function logicFixture(platform = process.platform) {
  const dir = await mkdtemp(path.join(tmpdir(), "nt-opencode-logic-"));
  await stage(dir, "shared.mjs", sharedUrl, { platform });
  const mod = await import(pathToFileURL(path.join(dir, "shared.mjs")).href);
  return { dir, mod };
}

test("tui startup bootstrap summarizes pages and builds the entry value", async () => {
  const { dir, mod } = await logicFixture();
  try {
    const seen = [];
    const state = await mod.runStartupBootstrap(
      {},
      {},
      async (args, options) => {
        seen.push({ args, options });
        return {
          code: 0,
          stdout: "# You\nrules\n# Director\nwants\n",
          stderr: "",
        };
      },
    );
    assert.deepEqual(seen[0].args, ["--seeded", "wide", "--rcfiles"]);
    assert.equal(state.success, true);
    assert.equal(state.phrase, undefined);
    assert.match(
      state.line,
      /^nt: preloaded 2 notebook pages — You, Director \(\d+ B\)\.$/,
    );
    assert.match(state.value, /^✅ # You\nrules\n# Director\nwants\n\n$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tui startup bootstrap reports failure and timeout details", async () => {
  const { dir, mod } = await logicFixture();
  try {
    const failed = await mod.runStartupBootstrap(
      {},
      {},
      async () => ({ code: 1, stdout: "", stderr: "boom" }),
    );
    assert.equal(failed.success, false);
    assert.equal(
      failed.line,
      "nt: notebook context unavailable — exit code 1: boom",
    );
    assert.match(failed.value, /^❌ • exit code 1\n\nboom\n\n$/);

    const timedOut = await mod.runStartupBootstrap(
      {},
      {},
      async () => ({ code: null, stdout: "", stderr: "", timedOut: true }),
    );
    assert.equal(timedOut.success, false);
    assert.equal(timedOut.exitCode, 124);
    assert.match(
      timedOut.line,
      /^nt: notebook context unavailable — nt about timed out after 10 seconds/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tui bootstrap respects terms option and disabled switches", async () => {
  const { dir, mod } = await logicFixture();
  try {
    assert.deepEqual(mod.bootstrapArgs({}), ["--seeded", "wide", "--rcfiles"]);
    assert.deepEqual(mod.bootstrapArgs({ terms: '["A"]' }), [
      "--seeded",
      "wide",
      "--terms",
      '["A"]',
      "--rcfiles",
    ]);

    assert.equal(mod.tuiBootstrapDisabled({ bootstrap: false }), true);
    assert.equal(mod.tuiBootstrapDisabled({ ntabout: false }), true);
    assert.equal(
      mod.tuiBootstrapDisabled({}, { NTABOUT_NO_BOOTSTRAP: "1" }),
      true,
    );
    assert.equal(
      mod.tuiBootstrapDisabled({}, {}, ["opencode", "tui.js", "--no-ntabout"]),
      true,
    );
    assert.equal(mod.tuiBootstrapDisabled({}, {}, ["opencode", "tui.js"]), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("bootstrap toast reports the load outcome for pre-prompt evidence", async () => {
  const { dir, mod } = await logicFixture();
  try {
    const ok = mod.bootstrapToast({
      success: true,
      line: "nt: preloaded 2 notebook pages — A, B (1.2 KB).",
    });
    assert.equal(ok.title, "nt about");
    assert.equal(ok.variant, "success");
    assert.equal(ok.message, "nt: preloaded 2 notebook pages — A, B (1.2 KB).");

    const bad = mod.bootstrapToast({
      success: false,
      line: "nt: notebook context unavailable — exit code 1: boom",
    });
    assert.equal(bad.title, "nt about failed");
    assert.equal(bad.variant, "error");
    assert.ok(bad.duration > ok.duration, "failure lingers longer than success");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tui session matching filters child and foreign-directory sessions", async () => {
  const { dir, mod } = await logicFixture();
  try {
    const directory = "/Users/me/project";
    assert.equal(
      mod.sessionMatches({ sessionID: "s", parentID: "p" }, directory),
      false,
    );
    assert.equal(
      mod.sessionMatches(
        { sessionID: "s", location: { directory: "/elsewhere" } },
        directory,
      ),
      false,
    );
    assert.equal(mod.sessionMatches({}, directory), false);
    assert.equal(
      mod.sessionMatches(
        { sessionID: "s", location: { directory } },
        directory,
      ),
      true,
    );
    assert.equal(
      mod.sessionMatches({ sessionID: "s" }, directory),
      true,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tui attach puts the entry only; the server owns the notice", async () => {
  const { dir, mod } = await logicFixture();
  try {
    const puts = [];
    const synthetics = [];
    const client = {
      session: {
        instructions: {
          entry: {
            list: async () => ({ data: [] }),
            put: async (input) => {
              puts.push(input);
              return { data: undefined };
            },
          },
        },
        synthetic: async (input) => {
          synthetics.push(input);
        },
      },
    };

    const state = { value: "notebook output", line: "nt: preloaded 1 page" };
    const result = await mod.attachToSession(client, "ses_1", state);
    assert.deepEqual(result, { attached: true });
    assert.equal(puts.length, 1);
    assert.equal(puts[0].sessionID, "ses_1");
    assert.equal(puts[0].key, "nt-about");
    // First line of the value is the notice line the server will read back.
    assert.equal(
      puts[0].value,
      "nt: preloaded 1 page\n\nnotebook output\n\n",
    );
    // Display only: the TUI never posts the transcript notice.
    assert.deepEqual(synthetics, []);
    const existing = {
      session: {
        instructions: {
          entry: {
            list: async () =>
              ({ data: [{ key: "nt-about", value: "already" }] }),
          },
        },
      },
    };
    assert.deepEqual(
      await mod.attachToSession(existing, "ses_1", state),
      { attached: false, reason: "exists" },
    );

    assert.deepEqual(
      await mod.attachToSession(client, "ses_1", { value: "" }),
      { attached: false, reason: "no-value" },
    );

    const failing = {
      session: {
        instructions: {
          entry: {
            list: async () => ({ data: [] }),
            put: async () => {
              throw new Error("nope");
            },
          },
        },
      },
    };
    const failed = await mod.attachToSession(failing, "ses_1", state);
    assert.equal(failed.attached, false);
    assert.equal(failed.reason, "error");
    assert.equal(failed.error, "nope");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
