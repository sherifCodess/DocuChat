import { Router } from "express";
import { config } from "../lib/config";
import { registry } from "../lib/metrics";
import { authenticate } from "../middleware/auth";
import { requirePermission } from "../middleware/authorize";

const router = Router();
if (config.NODE_ENV !== "test") {
  router.use("/metrics", authenticate, requirePermission("roles:manage"));
}
router.get("/metrics", async (_req, res) => {
  res.set("Cache-Control", "no-store").set("Content-Type", registry.contentType)
    .send(await registry.metrics());
});
export default router;
