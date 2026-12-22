import ts from "typescript";
import { globSync, readFileSync } from "node:fs";
import { posix as path } from "node:path";
const files = globSync("src/**/*.{ts,tsx}").map((f) => f.replaceAll("\\", "/"));
const graph = new Map();
function layer(f) {
  return f.startsWith("src/shared/")
    ? 0
    : f.startsWith("src/features/")
      ? 1
      : f.startsWith("src/pages/")
        ? 2
        : 3;
}
for (const file of files) {
  const imports = ts.preProcessFile(
    readFileSync(file, "utf8"),
    true,
    true,
  ).importedFiles;
  const deps = [];
  for (const { fileName: name } of imports) {
    if (!name.startsWith(".")) continue;
    const base = path.join(path.dirname(file), name);
    const target = files.find((f) =>
      [
        base + ".tsx",
        base + ".ts",
        base + "/index.tsx",
        base + "/index.ts",
      ].includes(f),
    );
    if (!target) {
      if (!name.endsWith(".css")) throw Error("Unresolved module " + name);
      continue;
    }
    const own = file.split("/")[2] === target.split("/")[2];
    if (
      layer(target) > layer(file) ||
      (layer(file) === 1 && layer(target) === 1 && !own)
    )
      throw Error("Invalid dependency " + file + " → " + target);
    if (
      layer(file) > 1 &&
      layer(target) === 1 &&
      !/\/(index|access|History)\.tsx?$/.test(target)
    )
      throw Error("Private import " + target);
    deps.push(target);
  }
  graph.set(file, deps);
}
const done = new Set();
function visit(f, trail = []) {
  if (trail.includes(f))
    throw Error("Circular dependency " + trail.concat(f).join(" → "));
  if (done.has(f)) return;
  for (const dep of graph.get(f)) visit(dep, [...trail, f]);
  done.add(f);
}
for (const file of files) visit(file);
console.log("Checked", done.size, "modules");
