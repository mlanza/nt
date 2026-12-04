import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

const adapterUrl = new URL("../adapters/pi/nt.ts", import.meta.url);
const original = await readFile(adapterUrl, "utf8");

async function fixture({ terms, folders = false, argv = [], platform = process.platform, result = { code: 0, stdout: "expanded" } } = {}) {
  const source = original
    .replace('import { Box, Text } from "@earendil-works/pi-tui";', "class Box {} class Text {}")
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
  const messages = [];
  const renderers = new Map();
  install({
    registerFlag: (name, options) => flags.set(name, options),
    getFlag: (name) => name === "terms" ? terms : name === "folders" ? folders : undefined,
    registerMessageRenderer: (type, renderer) => renderers.set(type, renderer),
    on: (name, handler) => handlers.set(name, handler),
    async exec(command, args, options) {
      executions.push({ command, args, options });
      return result;
    },
    sendMessage: (message) => messages.push(message),
  });
  return { flags, executions, messages, renderers,
    start: (reason = "startup") => handlers.get("session_start")?.({ reason }, { cwd: process.cwd() }) };
}

test("Pi always requests rcfiles and forwards terms/folders without sourcing them", async () => {
  for (const platform of ["win32", "linux"]) {
    for (const folders of [false, true]) {
      const f = await fixture({ terms: '["Two words","What"]', folders, platform });
      await f.start();
      assert.equal(f.executions.length, 1);
      const call = f.executions[0];
      assert.deepEqual(call.args.slice(call.args.indexOf("about") + 1), [
        "--seeded", "--rcfiles", "--terms", '["Two words","What"]', ...(folders ? ["--folders"] : []),
      ]);
      assert.equal(call.command, platform === "win32" ? "deno" : "nt");
      assert.equal(call.options.cwd, process.cwd());
      assert.ok(call.options.signal);
      assert.equal(f.messages.length, 1);
    }
  }
});

test("omitted terms and folders request seeds and rcfiles; folders defaults off", async () => {
  const f = await fixture();
  await f.start();
  assert.equal(f.flags.get("terms").type, "string");
  assert.equal(f.flags.get("folders").default, false);
  const args = f.executions[0].args;
  assert.deepEqual(args.slice(args.indexOf("about") + 1), ["--seeded", "--rcfiles"]);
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
    const f = await fixture({ argv: [flag], folders: true });
    await f.start();
    assert.deepEqual([...f.renderers.keys()], ["nt-about-bootstrap"]);
    assert.deepEqual(f.executions, []);
    assert.deepEqual(f.messages, []);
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
