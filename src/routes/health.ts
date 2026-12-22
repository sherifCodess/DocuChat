import { live } from "../ai/access";
import { deployment,verifyStorage } from "../ai/ledger";
import { Router } from "express";
import { prisma } from "../lib/prisma";
import { cacheRedis } from "../cache/connection";
import { config } from "../lib/config";

const router = Router();
async function check(probe: () => Promise<unknown>) {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([probe(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Probe timeout")), 2000);
    })]);
    return { status: "ok" };
  } catch {
    return { status: "error" };
  } finally {
    clearTimeout(timer);
  }
}
router.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString(), environment: config.NODE_ENV });
});
router.get("/health/live", (_req, res) => {
  res.set("Cache-Control", "no-store").json({
    status: "ok", timestamp: new Date().toISOString(), uptime: process.uptime(),
  });
});
router.get("/health/ready", async (_req, res) => {
  const [database, redis] = await Promise.all([
    check(async () => prisma.$queryRaw`SELECT 1`),
    check(async () => {
      if (await cacheRedis.ping() !== "PONG") throw new Error("Redis unavailable");
    }),
  ]);
  const ledger=live ? await check(async()=>{
    const {client,identity,root}=deployment();
    await verifyStorage(client);
    if(await client.hget(root+"ledger","id")!==identity || await client.pttl(root+"ledger")!==-1)
      throw new Error("Ledger unavailable");
  }) : undefined;
  const healthy = database.status === "ok" && redis.status === "ok" && ledger?.status!=="error";
  res.set("Cache-Control", "no-store").status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded", checks: { database, redis, ledger },
    timestamp: new Date().toISOString(),
  });
});
export default router;
