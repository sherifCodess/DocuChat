import { DatabaseSync, backup } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { assertDisposablePostgres } from "../../src/lib/testDestination";

const layout = {
  User: "id name email passwordHash role tier isActive deletedAt createdAt updatedAt",
  Role: "id name description isDefault createdAt updatedAt",
  Permission: "id name description resource action createdAt",
  RolePermission: "roleId permissionId",
  UserRole: "userId roleId assignedAt assignedBy",
  RefreshToken: "id userId token expiresAt createdAt",
  Document: "id userId title content status createdAt updatedAt deletedAt deletedBy filename chunkCount error",
  Chunk: "id documentId index content tokenCount createdAt",
  Conversation: "id userId documentId title createdAt updatedAt",
  Message: "id conversationId documentId role content promptTokens completionTokens costUsd createdAt",
  UsageLog: "id userId action tokens costUsd metadata createdAt",
  WebhookEvent: "id provider eventType receivedAt processedAt payload",
};
const quote = (identifier: string) => '"' + identifier + '"';
function normalize(column: string, value: unknown) {
  if (value === null) return null;
  if (column === "isDefault" || column === "isActive") {
    if (![true,false,1,0].includes(value as boolean)) throw new Error("Invalid boolean");
    return Boolean(value);
  }
  if (!column.endsWith("At")) return value;
  let time = value;
  if (typeof time === "string" && !/(Z|[+-]\d\d:?\d\d)$/.test(time)) time = time.replace(" ","T")+"Z";
  return new Date(time as string | number).toISOString();
}

// Source is always an immutable snapshot. Never copy an open SQLite file with filesystem copy.
export async function snapshot(source: string, destination: string) {
  if (existsSync(destination)) throw new Error("Refusing to overwrite a backup");
  const db = new DatabaseSync(source, { readOnly: true });
  try { await backup(db, destination); } finally { db.close(); }
}

export async function copyAndVerify(db: DatabaseSync, client: Client) {
  if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Source integrity failed");
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  if (tables.some(t => !Object.hasOwn(layout,String(t.name)) && !String(t.name).startsWith("sqlite_")
      && t.name !== "_prisma_migrations")) throw new Error("Unmapped source table");
  const counts: Record<string, number> = {};
  for (const [table, spec] of Object.entries(layout)) {
    const columns = spec.split(" ");
    const fields = columns.map(quote).join(",");
    const names = db.prepare("PRAGMA table_info(" + quote(table) + ")").all().map(c => c.name);
    if (names.length !== columns.length || !columns.every(c => names.includes(c))) throw new Error("Schema drift in " + table);
    const select = "SELECT " + fields + " FROM " + quote(table);
    if ((await client.query(select + " LIMIT 1")).rowCount) throw new Error("Nonempty destination");
    const keys = columns[0] === "id" ? 1 : 2;
    const predicate = columns.slice(0,keys).map((c,i) => quote(c) + "=$" + (i+1)).join(" AND ");
    const digest = (row: unknown[]) => createHash("sha256").update(JSON.stringify(row)).digest("hex");
    counts[table] = 0;
    for (const row of db.prepare(select).iterate()) {
      const values = columns.map(c => normalize(c, row[c]));
      await client.query("INSERT INTO " + quote(table) + " (" + fields + ") VALUES (" +
        columns.map((_,i) => "$" + (i+1)).join(",") + ")", values);
      const check = await client.query(select + " WHERE " + predicate, values.slice(0,keys));
      if (check.rowCount !== 1 || digest(values) !== digest(columns.map(c => normalize(c,check.rows[0][c])))) {
        throw new Error("Parity failed in " + table);
      }
      counts[table]++;
    }
    const total = await client.query("SELECT COUNT(*) FROM " + quote(table));
    if (Number(total.rows[0].count) !== counts[table]) throw new Error("Count mismatch");
  }
  await client.query('UPDATE "Conversation" c SET "messageCount"=(SELECT count(*) FROM "Message" m WHERE m."conversationId"=c.id)');
  return counts;
}

export async function rehearse(path: string) {
  assertDisposablePostgres(process.env.DATABASE_URL);
  const db = new DatabaseSync(path, { readOnly: true });
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  // Prisma stores UTC timestamp without timezone. Parse its wall clock as UTC.
  client.setTypeParser(1114, value => new Date(value + "Z"));
  const schema = "rehearsal_" + randomUUID().replaceAll("-", "");
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query('CREATE SCHEMA ' + quote(schema));
    await client.query('SET LOCAL search_path TO ' + quote(schema) + ',public');
    for (const dir of readdirSync("prisma/migrations-postgresql").sort().filter(n => /^\d+_/.test(n))) {
      await client.query(readFileSync(join("prisma/migrations-postgresql",dir,"migration.sql"),"utf8"));
    }
    db.exec("BEGIN");
    return await copyAndVerify(db,client);
  } finally {
    db.close();
    try { await client.query("ROLLBACK"); } finally { await client.end(); }
  }
}
