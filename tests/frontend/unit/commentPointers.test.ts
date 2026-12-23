/**
 * The comments of the frontend point at code in other modules, as "filesOf
 * in ui/localDrop.ts". Nothing else reads them, so one that moved left its
 * pointers naming the module it was in.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const root = join(__dirname, "../../../flown/frontend");
const sources = new Map(
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".ts"))
    .map((path) => [path, readFileSync(join(root, path), "utf8")]),
);

/** A comment in one line, however it was wrapped */
const unwrapped = (source: string): string =>
  source.replace(/\s*\n\s*(?:\*(?!\/)|\/\/)[ \t]*/g, " ");

/**
 * Whether `source` declares `name`, as a member too, or exports it again;
 * an import alone, or a comment, does not count
 */
function declares(source: string, name: string): boolean {
  const code = source.replace(/\/\*[^]*?\*\/|\/\/.*/g, "");
  const declared = new RegExp(
    `\\b(?:function|const|let|class|interface|type|enum)\\s+${name}\\b` +
      `|^\\s+(?:(?:private|static|async|readonly|get|set)\\s+)*${name}\\s*[(=:?<]` +
      `|^export\\s*\\{[^}]*\\b${name}\\b`,
    "m",
  );
  return declared.test(code);
}

describe("the comments of the frontend", () => {
  it("name the module that has what they point at", () => {
    // A name with a capital or an underscore after its start, which a word
    // of the sentence has not ("as in ui/cloudReadout.ts")
    const pointer =
      /\b([A-Za-z]\w*[A-Z_]\w*)(?:\(\))? in ((?:[a-z]+\/)?[A-Za-z]+\.ts)\b/g;
    const wrong: string[] = [];
    let seen = 0;
    for (const [path, source] of sources) {
      for (const [, name, file] of unwrapped(source).matchAll(pointer)) {
        seen++;
        const named = [...sources].filter(([other]) =>
          file!.includes("/") ? other === file : basename(other) === file,
        );
        if (!named.some(([, text]) => declares(text, name!)))
          wrong.push(`${path}: ${name} in ${file}`);
      }
    }

    expect(wrong).toEqual([]);
    // The pattern still finds them
    expect(seen).toBeGreaterThan(50);
  });
});
