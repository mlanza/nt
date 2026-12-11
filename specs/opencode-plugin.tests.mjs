import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

const adapterUrl = new URL("../adapters/opencode/plugin/index.ts", import.meta.url);
const original = await readFile(adapterUrl, "utf8");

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
  spawn = defaultHandler,
  platform = process.platform,
  config,
} = {}) {
  const source = original
    .replaceAll("import.meta.url", JSON.stringify(adapterUrl.href))
    .replaceAll("process.platform", JSON.stringify(platform));
  const mod = await import(
    `data:text/javascript;base64,${
      Buffer.from(stripTypeScriptTypes(source)).toString("base64")
    }`
  );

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
          list: async () => entries,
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
    assert.match(f.puts[0].value, /^✅ Notebook context\n\n$/);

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
    { entries: [{ key: "nt-about", value: "already" }] },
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
    assert.match(f.puts[0].value, /^❌ • exit code 124/);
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
    assert.match(f.puts[0].value, /^❌ • exit code 124/);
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
