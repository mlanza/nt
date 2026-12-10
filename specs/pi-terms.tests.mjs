import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

const adapterUrl = new URL("../adapters/pi/nt.ts", import.meta.url);
const original = await readFile(adapterUrl, "utf8");

async function fixture({ terms, config = '', argv = [], platform = process.platform, result = { code: 0, stdout: "expanded" } } = {}) {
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
  const renderers = new Map();
  const tools = new Map();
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
    sendMessage: (message) => messages.push(message),
  };
  installBootstrap(api);
  installTerms(api);
  return { flags, executions, messages, renderers, tools,
    start: (reason = "startup") => handlers.get("session_start")?.({ reason }, { cwd: process.cwd() }) };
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

test("skip flags preserve renderer but never run about", async () => {
  for (const flag of ["-c", "--continue", "--continue=true", "--no-ntabout"]) {
    const f = await fixture({ argv: [flag] });
    await f.start();
    assert.deepEqual([...f.renderers.keys()], ["nt-about-bootstrap"]);
    assert.deepEqual(f.executions, []);
    assert.deepEqual(f.messages, []);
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

test("reload/resume skip bootstrap; new sessions run it", async () => {
  const f = await fixture();
  await f.start("reload");
  await f.start("resume");
  assert.deepEqual(f.executions, []);
  await f.start("new");
  assert.equal(f.executions.length, 1);
});
