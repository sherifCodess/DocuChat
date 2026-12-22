import { Client } from "pg";
import { DatabaseSync } from "node:sqlite";
import { snapshot, copyAndVerify } from "./rehearse";

// Offline operator tool. No dotenv or implicit default destination.
async function main() {
  const [action, confirmation, ...args] = process.argv.slice(2);
  const url = process.env.CUTOVER_DATABASE_URL;
  if (!url || !/^postgres(ql)?:\/\//.test(url) || !confirmation ||
      new URL(url).pathname!=="/"+confirmation) throw new Error();
  const client = new Client({connectionString:url});
  client.setTypeParser(1114,value=>new Date(value+"Z"));
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await client.query("SET LOCAL search_path TO public");
    if ((await client.query("SELECT current_database() AS db")).rows[0].db!==confirmation) throw new Error();
    if(action==="--copy-approved" && args.length===2) {
      await client.query('LOCK TABLE "User", "Document", "Message", "Role", "Permission", "Conversation", "Chunk", "UsageLog", "UserRole", "RolePermission", "RefreshToken", "WebhookEvent" IN ACCESS EXCLUSIVE MODE NOWAIT');
      if ((await client.query(`SELECT 1 FROM "User" UNION ALL SELECT 1 FROM "AITrace"
        UNION ALL SELECT 1 FROM "AIAuditLog" LIMIT 1`)).rowCount) throw new Error();
      await snapshot(args[0],args[1]);
      const db = new DatabaseSync(args[1],{readOnly:true});
      try {
        const counts = await copyAndVerify(db,client);
        await client.query("COMMIT");
        console.info("Verified counts",counts);
      } finally {db.close();}
    } else if (action==="--reindex-approved-synthetic" && args.length===2) {
      const result=await client.query(`UPDATE "Document" SET synthetic=true,revision=revision+1,
        status='pending',"indexedProfile"=NULL,"pendingProfile"=NULL,"resumeAt"=NULL,
        "updatedAt"=now(),error=NULL WHERE id=$1 AND "userId"=$2 AND "deletedAt" IS NULL
        AND status='ready' AND length(trim(content))>0 AND "indexedProfile" IS NULL`,args);
      if(result.rowCount!==1) throw new Error();
      await client.query("COMMIT");
      console.info("One revision queued for recovery");
    } else throw new Error();
  } finally {await client.end();} // Disconnect rolls any uncommitted transaction back.
}
main().catch(()=>{console.error("Operation failed. Verify destination and backup before retrying.");process.exitCode=1;});
