import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

const adapterUrl = new URL("../adapters/pi/nt.ts", import.meta.url);
const original = await readFile(adapterUrl, "utf8");

async function fixture(raw, configs = {}, argv = [], folders = {}, platform = process.platform) {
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
    .replaceAll("process.platform", JSON.stringify(platform))
    .replaceAll("import.meta.url", JSON.stringify(adapterUrl.href))
    .replaceAll("argv = process.argv", `argv = ${JSON.stringify(["node", "pi", ...argv])}`);
  const { installNtAboutBootstrap: install } = await import(
    `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString("base64")}`
  );
  const flags = new Map();
  const handlers = new Map();
  const executions = [];
  const folderCalls = [];
  const messages = [];
  const renderers = new Map();
  install({
    registerFlag: (name, options) => flags.set(name, options),
    getFlag: (name) => name === "terms" ? raw : name === "folders" ? argv.includes("--folders") : undefined,
    registerMessageRenderer: (type, renderer) => renderers.set(type, renderer),
    on: (name, handler) => handlers.set(name, handler),
    async exec(command, args, options) {
      if (!args.includes("about")) {
        folderCalls.push({ command, args, options });
        if (folders.error) throw new Error(folders.error);
        return { code: 0, stdout: "", ...folders };
      }
      executions.push(args.slice(args.indexOf("about") + 1));
      return { code: 0, stdout: "expanded" };
    },
    sendMessage: (message) => messages.push(message),
  });
  return { flags, executions, folderCalls, messages, renderers,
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
    const f = await fixture('["What"]', {}, [flag, "--folders"]);
    assert.deepEqual([...f.renderers.keys()], ["nt-about-bootstrap"]);
    await f.start();
    assert.deepEqual(f.executions, []);
    assert.deepEqual(f.folderCalls, []);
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

test("folders is opt-in and defaults to false", async () => {
  for (const raw of [undefined, '["What"]']) {
    const f = await fixture(raw, {}, [], { stdout: "@ignored\n" });
    assert.equal(f.flags.get("folders").type, "boolean");
    assert.equal(f.flags.get("folders").default, false);
    await f.start();
    assert.deepEqual(f.folderCalls, []);
    assert.deepEqual(f.executions, raw ? [["What"]] : []);
    assert.ok(f.messages.every((message) => !message.content.includes("@ignored")));
  }
});

test("folders merges after CLI/config terms, keeping first occurrence without sorting", async () => {
  const f = await fixture('["Zulu","@nt"]', { [configPath]: "Config\nZulu\n@parent" }, ["--folders"],
    { stdout: "@nt\r\n@child\r\n@parent\r\n@child\r\n\r\n" });
  await f.start();
  assert.deepEqual(f.executions, [["Zulu", "@nt", "Config", "@parent", "@child"]]);
  assert.match(f.messages[0].content, /# folders\n@nt\r\n@child/);
});

test("folder-only startup runs about without CLI/config terms on both platforms", async () => {
  for (const platform of ["win32", "linux"]) {
    const f = await fixture(undefined, {}, ["--folders"], { stdout: "@nt\n" }, platform);
    await f.start();
    assert.deepEqual(f.executions, [["@nt"]]);
    assert.equal(f.folderCalls.length, 1);
    const call = f.folderCalls[0];
    assert.equal(call.options.cwd, process.cwd());
    assert.ok(call.options.timeout > 0);
    assert.equal(call.options.maxBuffer, 50 * 1024);
    if (platform === "win32") {
      assert.equal(call.command, "pwsh");
      assert.deepEqual(call.args.slice(0, 2), ["-NoProfile", "-File"]);
      assert.match(call.args[2], /folders\.ps1$/);
    } else {
      assert.match(call.command, /[/\\]bin[/\\]folders$/);
      assert.deepEqual(call.args, []);
    }
  }
});

test("folders failures are visible but do not discard other sources", async () => {
  for (const folders of [
    { error: "pwsh missing" },
    { code: 1, stderr: "bad cwd" },
    { code: 143, killed: true, stdout: "@partial" },
    { truncated: true, stdout: "@partial" },
  ]) {
    const f = await fixture('["What"]', {}, ["--folders"], folders);
    await f.start();
    assert.deepEqual(f.executions, [["What"]]);
    assert.match(f.messages[0].content, /⚠/);
    assert.doesNotMatch(f.messages[0].content, /@partial/);
  }
  const empty = await fixture(undefined, {}, ["--folders"], { error: "pwsh missing" });
  await empty.start();
  assert.deepEqual(empty.executions, []);
  assert.match(empty.messages[0].content, /❌/);
});

test("reload/resume do not rerun bootstrap; new sessions do", async () => {
  const f = await fixture('["What"]');
  await f.start("reload");
  await f.start("resume");
  assert.deepEqual(f.executions, []);
  await f.start("new");
  assert.deepEqual(f.executions, [["What"]]);
});
