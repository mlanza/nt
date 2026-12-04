#!/usr/bin/env -S deno run --allow-run

const decoder = new TextDecoder();
const encoder = new TextEncoder();

function nt(args, options = {}) {
  return new Deno.Command(Deno.build.os === "windows" ? "cmd.exe" : "nt", {
    args: Deno.build.os === "windows" ? ["/d", "/c", "nt", ...args] : args,
    stderr: "inherit",
    ...options,
  });
}

console.log("# Roles");

const tags = await nt(["tags", "Hat"], { stdout: "piped" }).output();
if (!tags.success) Deno.exit(tags.code);

const names = decoder.decode(tags.stdout).split(/\r?\n/);
if (names.at(-1) === "") names.pop();
names.sort((a, b) => a.localeCompare(b));

const props = nt(["props", "description", "--heading", "2", "--vacant"], {
  stdin: "piped",
  stdout: "inherit",
}).spawn();
const writer = props.stdin.getWriter();
await writer.write(encoder.encode(names.length ? `${names.join("\n")}\n` : ""));
await writer.close();
Deno.exit((await props.status).code);
