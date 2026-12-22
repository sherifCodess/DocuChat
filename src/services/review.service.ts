import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { appEvents } from "../lib/events";
import { cacheDelPattern, cacheGetOrSet } from "../cache/cache";
import { refusal } from "./rag.service";

export function computePriority(value:number) {
  const priority=value<0.2?"URGENT":value<0.4?"HIGH":value<0.6?"NORMAL":"LOW";
  const minutes={URGENT:15,HIGH:30,NORMAL:60,LOW:240}[priority];
  return {priority,slaDeadline:new Date(Date.now()+minutes*60000)} as const;
}

export async function authorizeReviewer(tx:Prisma.TransactionClient, reviewer:string) {
  const roles=await tx.$queryRaw`SELECT r.id FROM "UserRole" ur JOIN "Role" r ON r.id=ur."roleId"
    JOIN "User" u ON u.id=ur."userId"
    WHERE u.id=${reviewer} AND u."isActive" AND u."deletedAt" IS NULL
    AND r.name IN ('admin','moderator') FOR SHARE OF ur,r,u` as unknown[];
  if(!roles.length) throw new AppError("Reviewer role required",403,"FORBIDDEN");
}

export async function claimNext(reviewer:string) {
  return prisma.$transaction(async tx=>{
    await authorizeReviewer(tx,reviewer);
    const [item]=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "ReviewQueue"
      WHERE status IN ('PENDING','ESCALATED') AND "ownerId"<>${reviewer}
      ORDER BY priority DESC,"createdAt",id LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if(!item) return null;
    return tx.reviewQueue.update({where:{id:item.id},data:{reviewedBy:reviewer,status:"IN_REVIEW"}});
  });
}

type Decision={decision:"APPROVED"|"REJECTED";editedAnswer?:string;reviewerNotes?:string};
export async function decide(reviewer:string,id:string,decision:Decision) {
  const owner=await prisma.$transaction(async tx=>{
    await authorizeReviewer(tx,reviewer);
    await tx.$queryRaw`SELECT id FROM "ReviewQueue" WHERE id=${id} FOR UPDATE`;
    const item=await tx.reviewQueue.findFirst({where:{id,status:"IN_REVIEW",reviewedBy:reviewer,ownerId:{not:reviewer}}});
    if(!item) throw new AppError("No active assignment",409,"REVIEW_CONFLICT");
    const approved=decision.decision==="APPROVED";
    const sources=item.sources as {documentId:string;revision:number}[];
    if(approved) for(const source of sources) {
      const rows=await tx.$queryRaw<unknown[]>`SELECT id FROM "Document" WHERE id=${source.documentId}
        AND "userId"=${item.ownerId} AND revision=${source.revision} AND "deletedAt" IS NULL AND status='ready' FOR SHARE`;
      if(!rows.length) throw new AppError("Evidence changed",409,"DOCUMENT_CHANGED");
    }
    const reviewedAt=new Date();
    await tx.message.update({where:{id:item.messageId,role:"assistant",conversation:{userId:item.ownerId}},
      data:{content:approved ? decision.editedAnswer??item.generatedAnswer : refusal,humanReviewed:true,
        metadata:{confidence:item.confidence,citations:approved?sources:[],reviewStatus:decision.decision}}});
    await tx.reviewQueue.update({where:{id},data:{status:decision.decision,reviewedAt,
      editedAnswer:approved?decision.editedAnswer:null,reviewerNotes:decision.reviewerNotes}});
    await tx.aITrace.create({data:{userId:item.ownerId,correlationId:randomUUID(),taskType:"review_feedback",
      details:{reviewId:id,reviewer,status:decision.decision,edited:!!decision.editedAnswer,
        confidence:item.confidence,notesProvided:!!decision.reviewerNotes,elapsedMs:+reviewedAt- +item.createdAt}}});
    return item.ownerId;
  });
  await cacheDelPattern("conversations:"+owner+":*");
  return {id,status:decision.decision};
}

export async function escalate(now=new Date()) {
  const active={status:{in:["PENDING","IN_REVIEW","ESCALATED"] as ("PENDING"|"IN_REVIEW"|"ESCALATED")[]}};
  const urgent=await prisma.reviewQueue.updateManyAndReturn({where:{...active,escalatedAt:null,
    slaDeadline:{lte:new Date(+now+900000)}},data:{priority:"URGENT",escalatedAt:now},select:{id:true}});
  for(const item of urgent) appEvents.emit("review:escalated",item);
  const late=await prisma.reviewQueue.updateManyAndReturn({where:{...active,breachedAt:null,slaDeadline:{lte:now}},
    data:{breachedAt:now,status:"ESCALATED",reviewedBy:null},select:{id:true}});
  for(const item of late) appEvents.emit("review:sla_breached",item);
  return {urgent:urgent.length,late:late.length};
}

export function reviewMetrics(){
  return cacheGetOrSet("reviews:metrics",300,async()=>{
    const [totals]=await prisma.$queryRaw<Record<string,number>[]> `SELECT
      count(*) FILTER (WHERE status='PENDING')::int pending,
      count(*) FILTER (WHERE status='IN_REVIEW')::int reviewing,
      count(*) FILTER (WHERE status='ESCALATED')::int escalated,
      count(*) FILTER (WHERE status='APPROVED')::int approved,
      count(*) FILTER (WHERE status='REJECTED')::int rejected,
      coalesce(avg(extract(epoch FROM ("reviewedAt"-"createdAt"))),0)::float8 AS "turnaroundSeconds",
      coalesce(avg((status='APPROVED')::int) FILTER (WHERE "reviewedAt" IS NOT NULL),0)::float8 AS "approvalRate",
      coalesce(avg(("editedAnswer" IS NOT NULL)::int) FILTER (WHERE status='APPROVED'),0)::float8 AS "editRate",
      coalesce(avg((coalesce("reviewedAt",now())<="slaDeadline")::int) FILTER
        (WHERE "reviewedAt" IS NOT NULL OR now()>"slaDeadline"),0)::float8 AS "slaCompliance" FROM "ReviewQueue"`;
    return totals;
  });
}
