import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../middleware/auth";
import { requirePermission } from "../middleware/authorize";
import { apiLimiter, chatLimiter } from "../middleware/rateLimit";
import { validate } from "../middleware/validate";
import { routes } from "../ai/routes";
import { runAgent } from "../agents/executor";
import { config } from "../lib/config";
import { requireDemo } from "../ai/access";
import { AppError } from "../lib/errors";

const router = Router();
/**
 * @swagger
 * /agent/research:
 *   post:
 *     summary: Research a question across accessible documents
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [question]
 *             properties:
 *               question: { type: string, maxLength: 10000 }
 *     responses:
 *       200: { description: Answer with sources, confidence and termination metadata }
 *       429: { description: Limit reached }
 *       503: { description: AI unavailable }
 */
router.post("/research", authenticate, apiLimiter, chatLimiter, requirePermission("conversations:create"),
  requirePermission("documents:read"), validate(z.object({ body: z.strictObject({
    question: z.string().trim().min(1).max(10000),
  }) })), async (req, res) => {
    if (!config.RESEARCH_ENABLED) {
      requireDemo(req.user!.id);
      throw new AppError("Research temporarily unavailable", 503, "RESEARCH_UNAVAILABLE");
    }
    if (!routes.agent?.length || !routes.embedding?.length) throw new AppError("AI unavailable", 503, "AI_UNAVAILABLE");
    const data = await runAgent({ userId: req.user!.id, correlationId: req.correlationId! }, req.body.question);
    res.set("Cache-Control", "no-store").json({ success: true, data });
  });
export default router;
