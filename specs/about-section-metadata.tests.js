import { assertEquals, assertThrows } from "@std/assert";
import { parse } from "jsr:@std/toml";
import { sectionMetadata } from "../bin/nt.d/libs/about-sections.js";

Deno.test("sections exist only when configured", () => {
  assertEquals(sectionMetadata({}), []);
  assertEquals(sectionMetadata({ sections: {} }), []);
});

Deno.test("section keys and English titles come from TOML", () => {
  assertEquals(sectionMetadata(parse('[sections]\nskills = "Skills"\nsee-also = "See Also"\nshell = "Commands"')), [
    { key: "skills", title: "Skills" },
    { key: "see-also", title: "See Also" },
    { key: "shell", title: "Commands" },
  ]);
  assertEquals(sectionMetadata({ sections: { related: "Related Reading" } }), [
    { key: "related", title: "Related Reading" },
  ]);
});

Deno.test("invalid section metadata is rejected", () => {
  for (const sections of [false, [], "Skills", { skills: 1 }, { skills: " " }]) {
    assertThrows(() => sectionMetadata({ sections }));
  }
});
