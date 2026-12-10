import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

// Load the adapter without a Pi installation. Only its UI dependency is stubbed;
// the actual command and input handlers run against a mock ExtensionAPI.
const adapterUrl = new URL("../adapters/pi/nt.ts", import.meta.url);
const source = (await readFile(adapterUrl, "utf8"))
  .replace('import { Box, Text } from "@earendil-works/pi-tui";',
    "class Box {} class Text {}")
  .replace(/import \{ truncateHead, type ExtensionAPI \} from .*?;/, "const truncateHead = (content) => ({ content, truncated: false });")
  .replace('import { Type } from "typebox";', 'const Type = { Object: (x) => x, Array: (x) => x, String: () => ({}) };')
  .replaceAll("import.meta.url", JSON.stringify(adapterUrl.href));
const { default: install } = await import(
  `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString("base64")}`
);

function fixture() {
  const handlers = new Map();
  const commands = new Map();
  const executions = [];
  const messages = [];
  install({
    on: (name, handler) => handlers.set(name, handler),
    registerCommand: (name, command) => commands.set(name, command),
    registerTool() {},
    registerFlag() {},
    registerMessageRenderer() {},
    exec: async (...args) => {
      executions.push(args);
      return { code: 0, stdout: "expanded" };
    },
    sendUserMessage: (...args) => messages.push(args),
  });
  return { input: handlers.get("input"), raw: commands.get("raw").handler,
    executions, messages };
}

test("plain, empty and malformed-link prompts bypass execution unchanged", async () => {
  const f = fixture();
  for (const text of ["hello", "  hello\n", "", "  ", "[link]", "[[unfinished", "[[]]", "[[two\nlines]]"]) {
    assert.deepEqual(await f.input({ text, source: "interactive" }), { action: "continue" });
  }
  assert.equal(f.executions.length, 0);
});

test("wikilinks retain expansion, including existing escape/fence handling", async () => {
  const f = fixture();
  for (const text of ["Explain [[Soul]]", "[[One]] and [[Two]]", "[[[Soul]]]", "```\n[[Soul]]\n```", "#[[Soul]]"]) {
    assert.deepEqual(await f.input({ text, source: "interactive" }), { action: "transform", text: "expanded" });
    assert.equal(f.executions.at(-1)[1].at(-2), "expand");
    assert.equal(f.executions.at(-1)[1].at(-1), text);
  }
  assert.equal(f.executions.length, 5);
});

test("extension-authored input never expands", async () => {
  const f = fixture();
  assert.deepEqual(await f.input({ text: "[[Soul]]", source: "extension" }), { action: "continue" });
  assert.equal(f.executions.length, 0);
});

test("/raw preserves its payload and disables template expansion", async () => {
  const f = fixture();
  const payload = "  /skill:example [[Soul]] [[[Soul]]]\nsecond line  ";
  await f.raw(payload, { isIdle: () => true });
  assert.deepEqual(f.messages, [[payload, { expandPromptTemplates: false }]]);
  await f.input({ text: f.messages[0][0], source: "extension" });
  assert.equal(f.executions.length, 0);
});

test("/raw steers when busy and gives usage for an empty payload", async () => {
  const f = fixture();
  await f.raw("[[Soul]]", { isIdle: () => false });
  assert.deepEqual(f.messages[0], ["[[Soul]]", { expandPromptTemplates: false, deliverAs: "steer" }]);
  const notices = [];
  await f.raw("  ", { ui: { notify: (...args) => notices.push(args) } });
  assert.deepEqual(notices, [["Usage: /raw <prompt>", "warning"]]);
  assert.equal(f.messages.length, 1);
});
