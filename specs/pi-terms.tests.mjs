import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

const adapterUrl = new URL("../adapters/pi/nt.ts", import.meta.url);
const original = await readFile(adapterUrl, "utf8");

async function fixture({ terms, config = '', argv = [], platform = process.platform, result = { code: 0, stdout: "expanded" }, entries = [] } = {}) {
  const source = original
    .replace('import { Box, Text } from "@earendil-works/pi-tui";', "class Box {} class Text {}")
    .replace(/import \{ truncateHead, type ExtensionAPI \} from .*?;/, "const truncateHead = (content) => ({ content, truncated: false });")
    .replace('import { Type } from "typebox";', 'const Type = { Object: (x) => x, Array: (x) => x, String: () => ({}) };')
    .replace('await readFile(configPath, "utf8")', JSON.stringify(config))
    .replaceAll("process.platform", JSON.stringify(platform))
    .replaceAll("import.meta.url", JSON.stringify(adapterUrl.href))
    .replaceAll("argv = process.argv", `argv = ${JSON.stringify(["node", "pi", ...argv])}`);
  const { installNtAboutBootstrap: installBootstrap, installNtTermsTool: installTerms } = await import(
    `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString("base64")}`
  );
  const flags = new Map();
  const handlers = new Map();
  const executions = [];
  const messages = [];
  const sendOptions = [];
  const renderers = new Map();
  const tools = new Map();
  const sessionEntries = new Map([["session-1", entries]]);
  let activeSessionId = "session-1";
  const api = {
    registerFlag: (name, options) => flags.set(name, options),
    getFlag: (name) => name === "terms" ? terms : undefined,
    registerMessageRenderer: (type, renderer) => renderers.set(type, renderer),
    registerTool: (tool) => tools.set(tool.name, tool),
    on: (name, handler) => handlers.set(name, handler),
    async exec(command, args, options) {
      executions.push({ command, args, options });
      return result;
    },
    sendMessage: (message, options) => {
      messages.push(message);
      sendOptions.push(options);
      sessionEntries.get(activeSessionId).push({
        type: "custom_message",
        customType: message.customType,
        content: message.content,
        display: message.display,
        details: message.details,
      });
    },
  };
  installBootstrap(api);
  installTerms(api);
  const context = (sessionId) => {
    activeSessionId = sessionId;
    if (!sessionEntries.has(sessionId)) sessionEntries.set(sessionId, []);
    return { cwd: process.cwd(), sessionManager: { getSessionId: () => sessionId, getBranch: () => sessionEntries.get(sessionId) } };
  };
  return { flags, executions, messages, sendOptions, renderers, tools,
    start: (reason = "startup", sessionId = "session-1") => handlers.get("session_start")?.({ reason }, context(sessionId)),
    beforeStart: (sessionId = "session-1") => handlers.get("before_agent_start")?.({}, context(sessionId)),
    lookup: (terms, sessionId = "session-1") => tools.get("terms").execute("tool-1", { terms }, undefined, undefined, context(sessionId)),
  };
}

test("Pi requests wide seeded about with rcfiles", async () => {
  for (const platform of ["win32", "linux"]) {
    const f = await fixture({ terms: '["Two words","What"]', platform });
    await f.start();
    assert.equal(f.executions.length, 1);
    const call = f.executions[0];
    assert.deepEqual(call.args.slice(call.args.indexOf("about") + 1), [
      "--seeded", "wide", "--terms", '["Two words","What"]', "--rcfiles",
    ]);
    assert.equal(call.command, platform === "win32" ? "deno" : "nt");
    assert.equal(call.options.cwd, process.cwd());
    assert.ok(call.options.signal);
    assert.equal(f.messages.length, 1);
    assert.equal(f.flags.has("folders"), false);
  }
});

test("terms returns notebook content on every lookup despite identical bootstrap history", async () => {
  const f = await fixture({ result: { code: 0, stdout: "You\n\n# You\nExisting instructions", stderr: "" } });
  await f.start();
  for (let lookup = 0; lookup < 2; lookup++) {
    const result = await f.lookup(["You"]);
    assert.deepEqual(result.details, { terms: ["You"], exitCode: 0 });
    assert.match(result.content[0].text, /# You\nExisting instructions/);
    assert.doesNotMatch(result.content[0].text, /Already in startup context/);
    assert.equal(result.isError, false);
  }
  assert.equal(f.executions.length, 3);
  assert.equal(f.messages.length, 1);
});

test("terms returns content and errors regardless of bootstrap history or session", async () => {
  for (const existing of ["✅ Different content", "❌ You"]) {
    const f = await fixture({ entries: [{ type: "custom_message", customType: "nt-about-bootstrap", content: existing, display: true }], result: { code: 0, stdout: "You", stderr: "" } });
    assert.match((await f.lookup(["You"])).content[0].text, /You/);
  }
  const f = await fixture();
  await f.start();
  assert.match((await f.lookup(["You"], "session-2")).content[0].text, /expanded/);
  const failed = await fixture({ entries: [{ type: "custom_message", customType: "nt-about-bootstrap", content: "❌ • exit code 1\n\nfailure", display: true }], result: { code: 1, stdout: "", stderr: "failure" } });
  const error = await failed.lookup(["You"]);
  assert.equal(error.isError, true);
  assert.match(error.content[0].text, /failure/);
  assert.equal(error.details.exitCode, 1);
});

test("terms tool also requests rcfiles", async () => {
  const f = await fixture();
  const tool = f.tools.get("terms");
  await tool.execute("tool-1", { terms: ["Two words", "What"] }, undefined);
  assert.equal(f.executions.length, 1);
  const call = f.executions[0];
  assert.deepEqual(call.args.slice(call.args.indexOf("about") + 1), [
    "--seeded", "wide", "Two words", "What", "--rcfiles",
  ]);
});

test("omitted terms request only wide seeded output", async () => {
  const f = await fixture();
  await f.start();
  assert.equal(f.flags.get("terms").type, "string");
  const args = f.executions[0].args;
  assert.deepEqual(args.slice(args.indexOf("about") + 1), ["--seeded", "wide", "--rcfiles"]);
});

test("script owns JSON validation; Pi forwards malformed values unchanged", async () => {
  const f = await fixture({ terms: "bad JSON", result: { code: 1, stdout: "", stderr: "--terms must be a JSON array of strings." } });
  await f.start();
  assert.ok(f.executions[0].args.includes("bad JSON"));
  assert.match(f.messages[0].content, /❌/);
  assert.match(f.messages[0].content, /JSON array/);
});

test("PowerShell seeds follow outcome marker without duplicate formatting", async () => {
  const stdout = 'What "Two words"\n\n↓↓↓\n\n# Expanded';
  const f = await fixture({ result: { code: 0, stdout, stderr: "" } });
  await f.start();
  assert.equal(f.messages[0].content, `✅ ${stdout}\n\n`);
  assert.equal((f.messages[0].content.match(/↓↓↓/g) ?? []).length, 1);
});

test("empty successful output creates no context message", async () => {
  const f = await fixture({ result: { code: 0, stdout: "", stderr: "" } });
  await f.start();
  assert.equal(f.executions.length, 1);
  assert.deepEqual(f.messages, []);
});

test("explicit skip flag preserves renderer but never runs about", async () => {
  for (const flag of ["--no-ntabout"]) {
    const f = await fixture({ argv: [flag] });
    await f.start();
    await f.beforeStart();
    assert.deepEqual([...f.renderers.keys()], ["nt-about-bootstrap"]);
    assert.deepEqual(f.executions, []);
    assert.deepEqual(f.messages, []);
  }
});

test("continued launch still bootstraps a later new session", async () => {
  for (const flag of ["-c", "--continue", "--continue=true"]) {
    const f = await fixture({ argv: [flag], entries: [
      { type: "custom_message", customType: "nt-about-bootstrap", content: "already", display: true },
    ] });
    await f.start();
    await f.beforeStart();
    assert.equal(f.executions.length, 0);
    await f.start("new", "session-2");
    await f.beforeStart("session-2");
    assert.equal(f.executions.length, 1);
    assert.equal(f.messages.length, 1);
  }
});

test("continued replacement waits for preload in either startup ordering", async () => {
  for (const flag of ["-c", "--continue", "--continue=true"]) {
    for (const launchFirst of [true, false]) {
      let finish;
      const result = new Promise((resolve) => { finish = resolve; });
      // Pi replaces the extension runtime; argv still describes the old launch.
      const f = await fixture({ argv: [flag], result });
      const first = launchFirst ? f.beforeStart("session-2") : f.start("new", "session-2");
      const second = launchFirst ? f.start("new", "session-2") : f.beforeStart("session-2");
      let ready = false;
      const request = Promise.resolve(launchFirst ? first : second).then(() => { ready = true; });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(ready, false);
      assert.equal(f.executions.length, 1);
      assert.equal(f.messages.length, 0);
      finish({ code: 0, stdout: "Fresh notebook context", stderr: "" });
      await Promise.all([first, second, request]);
      assert.equal(f.messages.length, 1);
      assert.deepEqual(f.sendOptions, [{ triggerTurn: false }]);
      await f.beforeStart("session-2");
      assert.equal(f.executions.length, 1);
    }
  }
});

test("continued launch never duplicates existing bootstrap in either ordering", async () => {
  for (const flag of ["-c", "--continue", "--continue=true"]) {
    for (const reason of ["startup", "new", "resume", "reload", "fork"]) {
      for (const launchFirst of [true, false]) {
        const f = await fixture({ argv: [flag], entries: [
          { type: "custom_message", customType: "nt-about-bootstrap", content: "already", display: true },
        ] });
        if (launchFirst) await f.beforeStart();
        await f.start(reason);
        await f.beforeStart();
        assert.equal(f.executions.length, 0);
        assert.equal(f.messages.length, 0);
      }
    }
  }
});

test("explicit no-ntabout opts out of later new sessions too", async () => {
  for (const argv of [["--no-ntabout"], ["-c", "--no-ntabout"]]) {
    const f = await fixture({ argv });
    await f.beforeStart("session-2");
    await f.start("new", "session-2");
    await f.beforeStart("session-2");
    assert.deepEqual([...f.renderers.keys()], ["nt-about-bootstrap"]);
    assert.equal(f.executions.length, 0);
    assert.equal(f.messages.length, 0);
  }
});

test("dotfile location adds the opt-in flag to bootstrap and terms", async () => {
  for (const location of ["dotfile", "temp", "dotfiles"]) {
    for (const platform of ["win32", "linux"]) {
      const f = await fixture({ config: `[cache]\nlocation = "${location}"`, platform });
      await f.start();
      await f.tools.get("terms").execute("tool-1", { terms: ["Coding"] }, undefined);
      for (const call of f.executions) {
        assert.equal(call.args.includes("--dotfile"), location === "dotfile");
      }
    }
  }
});

test("reload/resume preserve existing bootstrap; new sessions run it", async () => {
  const f = await fixture({ entries: [
    { type: "custom_message", customType: "nt-about-bootstrap", content: "already", display: true },
  ] });
  await f.start("reload", "session-1");
  await f.start("resume", "session-1");
  assert.deepEqual(f.executions, []);
  await f.start("new", "session-2");
  assert.equal(f.executions.length, 1);
});

test("session_start only bootstraps once per session", async () => {
  const f = await fixture();
  await f.start("startup", "session-1");
  await f.start("new", "session-1");
  assert.equal(f.executions.length, 1);
  assert.equal(f.messages.length, 1);
});

test("new sessions get their own preload after an earlier bootstrap", async () => {
  const f = await fixture();
  await f.start("startup", "session-1");
  await f.start("new", "session-2");
  await f.beforeStart("session-2");
  assert.equal(f.executions.length, 2);
  assert.equal(f.messages.length, 2);
});

test("first model request waits for bootstrap even when launcher submits first", async () => {
  for (const launchFirst of [true, false]) {
    let finish;
    const result = new Promise((resolve) => { finish = resolve; });
    const f = await fixture({ result });
    const first = launchFirst ? f.beforeStart() : f.start();
    const second = launchFirst ? f.start() : f.beforeStart();
    let ready = false;
    const request = Promise.resolve(launchFirst ? first : second).then(() => { ready = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ready, false);
    assert.equal(f.executions.length, 1);
    assert.equal(f.messages.length, 0);
    finish({ code: 0, stdout: "You preload", stderr: "" });
    await Promise.all([first, second, request]);
    assert.equal(ready, true);
    assert.equal(f.messages.length, 1);
    assert.deepEqual(f.sendOptions, [{ triggerTurn: false }]);
    await f.beforeStart();
    assert.equal(f.executions.length, 1);
  }
});

test("missing bootstrap is supplied regardless of session reason or old continue flag", async () => {
  for (const argv of [[], ["-c"], ["--continue"], ["--continue=true"]]) {
    for (const reason of ["startup", "new", "resume", "reload", "fork"]) {
      const f = await fixture({ argv });
      await f.start(reason);
      await f.beforeStart();
      assert.equal(f.executions.length, 1);
      assert.equal(f.messages.length, 1);
    }
  }
});

test("existing nt-about custom message blocks a second bootstrap", async () => {
  const f = await fixture({ entries: [{ type: "custom_message", customType: "nt-about-bootstrap", content: "already", display: true }] });
  await f.start("startup", "session-1");
  assert.equal(f.executions.length, 0);
  assert.equal(f.messages.length, 0);
});
