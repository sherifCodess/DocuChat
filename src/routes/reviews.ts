import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../middleware/auth";
import { apiLimiter } from "../middleware/rateLimit";
import { authorizeReviewer,claimNext,decide,reviewMetrics } from "../services/review.service";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";

/**
 * @swagger
 * /reviews:
 *   get:
 *     summary: List queued and assigned reviews in priority order
 *     responses:
 *       200: { description: Reviewer queue without drafts }
 * /reviews/metrics:
 *   get:
 *     summary: Reviewer statistics
 *     responses:
 *       200: { description: Queue counts, rates and turnaround seconds }
 * /reviews/claim:
 *   post:
 *     summary: Atomically assign the next review
 *     responses:
 *       200: { description: Assignment or null }
 * /reviews/{id}:
 *   get:
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     summary: Read your active assignment
 *     responses:
 *       200: { description: Question, evidence and private draft }
 * /reviews/{id}/decision:
 *   post:
 *     summary: Resolve an assigned draft
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [decision]
 *             properties:
 *               decision: { type: string, enum: [APPROVED, REJECTED] }
 *               editedAnswer: { type: string, maxLength: 10000 }
 *               reviewerNotes: { type: string, maxLength: 2000 }
 *     responses:
 *       200: { description: Decision recorded }
 *       409: { description: Assignment or evidence changed }
 * /memory:
 *   get:
 *     summary: List active personal memories
 *     responses:
 *       200: { description: Owner memories without raw vectors }
 * /memory/{id}:
 *   delete:
 *     summary: Forget a personal memory
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Memory deleted }
 *       404: { description: Memory not found }
 */
const router=Router();
router.use(authenticate,apiLimiter,async(req,res,next)=>{
  res.set("Cache-Control","no-store");
  await authorizeReviewer(prisma,req.user!.id);
  next();
});
router.get("/",async(req,res)=>{
  const data=await prisma.reviewQueue.findMany({where:{ownerId:{not:req.user!.id},OR:[
    {status:{in:["PENDING","ESCALATED"]}},{status:"IN_REVIEW",reviewedBy:req.user!.id}]},
    orderBy:[{priority:"desc"},{createdAt:"asc"},{id:"asc"}],take:100,
    select:{id:true,priority:true,status:true,createdAt:true,slaDeadline:true,confidence:true}});
  res.json({success:true,data});
});
router.get("/metrics",async(_req,res)=>{res.json({success:true,data:await reviewMetrics()});});
router.post("/claim",async(req,res)=>{res.json({success:true,data:await claimNext(req.user!.id)});});
router.get("/:id",async(req,res)=>{
  const data=await prisma.reviewQueue.findFirst({where:{id:req.params.id,reviewedBy:req.user!.id,status:"IN_REVIEW"}});
  if(!data) throw new AppError("No active assignment",404,"NOT_FOUND");
  res.json({success:true,data});
});
const decision=z.strictObject({decision:z.enum(["APPROVED","REJECTED"]),
  editedAnswer:z.string().trim().min(1).max(10000).optional(),reviewerNotes:z.string().trim().max(2000).optional()})
  .refine(v=>v.decision==="APPROVED" || !v.editedAnswer);
router.post("/:id/decision",async(req,res)=>{
  const parsed=decision.safeParse(req.body);
  if(!parsed.success) throw new AppError("Invalid decision",400,"BAD_REQUEST");
  res.json({success:true,data:await decide(req.user!.id,req.params.id,parsed.data)});
});
export default router;
