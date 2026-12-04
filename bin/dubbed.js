#!/usr/bin/env -S deno run --allow-run --allow-env

import { Command } from "jsr:@cliffy/command@1.0.0-rc.7";

const decoder = new TextDecoder();

async function runHerdr(args) {
  const command = new Deno.Command("herdr-app", {
    args,
    stdout: "piped",
    stderr: "piped",
  });
  const result = await command.output();
  if (!result.success) {
    throw new Error(decoder.decode(result.stderr).trim() || `exit ${result.code}`);
  }
  return decoder.decode(result.stdout);
}

function splitNameValues(parts) {
  return parts.flatMap((part) =>
    part
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  );
}

async function renameOrRead(nameParts) {
  const terminal = Deno.env.get("HC_TERMINAL_ID");
  if (!terminal) {
    if (nameParts.length === 0) return;
    throw new Error("Cannot set name except inside the Herdr App.");
  }

  const data = JSON.parse(await runHerdr(["ls"]));
  const tab = data.spaces
    .flatMap((space) => space.tabs)
    .find((tab) => tab.terminals.some((t) => t.terminal === terminal));

  if (!tab) {
    throw new Error("Could not find this shell’s Herdr App tab.");
  }

  if (nameParts.length > 0) {
    const name = splitNameValues(nameParts).join(", ");
    await runHerdr(["do", "tab.rename", "--id", tab.id, "--name", name]);
    console.log(splitNameValues([name]).join("\n"));
    return;
  }

  console.log(splitNameValues([tab.name]).join("\n"));
}

await new Command()
  .name("dubbed")
  .description(`Returns and/or names the current Herdr App tab to provide agents with behavioral cues.

Examples:
  Read the current tab name:
    dubbed

  Set and print the name:
    dubbed @Sasha @dev

Names are stored comma-separated and printed one per line. Names are used literally.`)
  .arguments("[name...:string]")
  .action(async (_options, ...names) => {
    await renameOrRead(names);
  })
  .parse(Deno.args);
