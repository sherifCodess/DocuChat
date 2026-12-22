const { createRequire } = require("node:module");
const assert = require("node:assert/strict");

assert.equal(process.versions.node.split(".")[0], "24", "DocuChat requires Node 24.x");
const adapter = createRequire(require.resolve("@prisma/adapter-better-sqlite3"));
for (const load of [require, adapter]) {
  const db = new (load("better-sqlite3"))(":memory:");
  try {
    assert.equal(db.prepare("SELECT 1").pluck().get(), 1);
  } finally {
    db.close();
  }
}
console.log("Node and both SQLite bindings ready", process.version);
