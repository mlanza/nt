import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

const adapterUrl = new URL("../adapters/pi/nt.ts", import.meta.url);
const original = await readFile(adapterUrl, "utf8");

async function fixture(raw, configs = {}, argv = []) {
  // Virtual config files and mocked execution: never reads or writes real notes.
  const source = original
    .replace('import { Box, Text } from "@earendil-works/pi-tui";', "class Box {} class Text {}")
    .replace('import { access, readFile } from "node:fs/promises";', `
      const configs = ${JSON.stringify(configs)};
      async function access(p) { if (!(p in configs)) throw new Error("missing"); }
      async function readFile(p) { return configs[p]; }
    `)
    .replace(/import \{ truncateHead, type ExtensionAPI \} from .*?;/, "const truncateHead = (content) => ({ content, truncated: false });")
    .replace('import { Type } from "typebox";', 'const Type = { Object: (x) => x, Array: (x) => x, String: () => ({}) };')
    .replaceAll("import.meta.url", JSON.stringify(adapterUrl.href))
    .replaceAll("argv = process.argv", `argv = ${JSON.stringify(["node", "pi", ...argv])}`);
  const { installNtAboutBootstrap: install } = await import(
    `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString("base64")}`
  );
  const flags = new Map();
  const handlers = new Map();
  const executions = [];
  const messages = [];
  const renderers = new Map();
  install({
    registerFlag: (name, options) => flags.set(name, options),
    getFlag: (name) => name === "terms" ? raw : undefined,
    registerMessageRenderer: (type, renderer) => renderers.set(type, renderer),
    on: (name, handler) => handlers.set(name, handler),
    async exec(command, args) {
      executions.push(args.slice(args.indexOf("about") + 1));
      return { code: 0, stdout: "expanded" };
    },
    sendMessage: (message) => messages.push(message),
  });
  return { flags, executions, messages, renderers,
    start: (reason = "startup") => handlers.get("session_start")?.({ reason }, { cwd: process.cwd() }) };
}

// Use the same path spelling as the adapter, on both Windows and Unix.
const { default: path } = await import("node:path");
const configPath = path.join(process.cwd(), ".ntaboutrc");

test("registers a string flag and prepends/deduplicates CLI terms", async () => {
  const f = await fixture('[" What ","Not","What"," "]', { [configPath]: "Not\nConfig\n" });
  assert.equal(f.flags.get("terms").type, "string");
  await f.start();
  assert.deepEqual(f.executions, [["What", "Not", "Config"]]);
  assert.match(f.messages[0].content, /^✅ What Not Config/);
});

test("skipped bootstrap still registers the universal renderer for saved messages", async () => {
  for (const flag of ["-c", "--continue", "--continue=true", "--no-ntabout"]) {
    const f = await fixture('["What"]', {}, [flag]);
    assert.deepEqual([...f.renderers.keys()], ["nt-about-bootstrap"]);
    await f.start();
    assert.deepEqual(f.executions, []);
    assert.deepEqual(f.messages, []);
  }
});

test("file-only, CLI-only, and combined terms use the same message renderer", async () => {
  for (const [raw, configs] of [
    [undefined, { [configPath]: "Config" }],
    ['["What"]', {}],
    ['["What"]', { [configPath]: "Config" }],
  ]) {
    const f = await fixture(raw, configs);
    await f.start();
    assert.equal(f.messages.length, 1);
    assert.ok(f.renderers.has(f.messages[0].customType));
    assert.equal(f.messages[0].customType, "nt-about-bootstrap");
  }
});

test("CLI-only bootstrap runs without config files", async () => {
  const f = await fixture('["Two words"]');
  await f.start();
  assert.deepEqual(f.executions, [["Two words"]]);
});

test("omitted and empty CLI terms preserve config bootstrap", async () => {
  for (const raw of [undefined, "[]", '[" "]']) {
    const f = await fixture(raw, { [configPath]: "Config" });
    await f.start();
    assert.deepEqual(f.executions, [["Config"]]);
  }
});

test("no terms and no configs does nothing", async () => {
  for (const raw of [undefined, "[]"]) {
    const f = await fixture(raw);
    await f.start();
    assert.deepEqual(f.executions, []);
    assert.deepEqual(f.messages, []);
  }
});

test("invalid JSON or non-string arrays report an error without execution", async () => {
  for (const raw of ["", "What", '"What"', "null", "{}", '["What",1]', true]) {
    const f = await fixture(raw, { [configPath]: "Config" });
    await f.start();
    assert.deepEqual(f.executions, []);
    assert.match(f.messages[0].content, /❌/);
    assert.match(f.messages[0].content, /--terms must be a JSON array of strings/);
  }
});

test("reload/resume do not rerun bootstrap; new sessions do", async () => {
  const f = await fixture('["What"]');
  await f.start("reload");
  await f.start("resume");
  assert.deepEqual(f.executions, []);
  await f.start("new");
  assert.deepEqual(f.executions, [["What"]]);
});
