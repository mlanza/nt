import { parse } from "jsr:@std/toml";

export function sectionMetadata(config) {
  const sections = config.sections ?? {};
  if (!sections || typeof sections !== "object" || Array.isArray(sections)) {
    throw new Error("[sections] must map property keys to titles.");
  }
  return Object.entries(sections).map(([key, title]) => {
    if (!key.trim() || typeof title !== "string" || !title.trim()) {
      throw new Error("[sections] keys and titles must be nonempty strings.");
    }
    return { key, title };
  });
}

if (import.meta.main) {
  let config = {};
  try {
    config = parse(await Deno.readTextFile(Deno.args[0]));
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  console.log(JSON.stringify(sectionMetadata(config)));
}
