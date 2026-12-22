import { Queue, Worker } from "bullmq";
import { queuePrefix } from "../lib/namespace";
import { redisConnection,producerConnection,workerTiming } from "./connection";
import { config } from "../lib/config";
import { cleanupMemory,extractInteraction } from "../services/memory.service";
import { escalate } from "../services/review.service";
import { logger } from "../lib/logger";
import { prisma } from "../lib/prisma";
import { appEvents } from "../lib/events";
import type { Scope } from "../ai/contracts";

export async function reconcileInterrupted(now=Date.now()) {
  return prisma.usageLog.updateMany({where:{action:"ai_reserved",costUsd:0,
    createdAt:{lt:new Date(now-300000)}},data:{action:"ai_interrupted"}});
}

export function maintenance() {
  const name="ai-maintenance";
  const queue=new Queue(name,{prefix:queuePrefix,connection:producerConnection,
    defaultJobOptions:{removeOnComplete:100,removeOnFail:100}});
  const worker=new Worker(name,async job=>{
    try {
      if(job.name==="escalate") {
        await escalate();
        await reconcileInterrupted();
      } else if(job.name==="cleanup") await cleanupMemory();
      else if(job.name==="extract") await extractInteraction(job.data.scope,job.data.messageId);
    }catch{throw new Error("Maintenance job failed");}
  },{connection:redisConnection,prefix:queuePrefix,concurrency:1,...workerTiming});
  const failed=()=>{ logger.error("maintenance:failed"); };
  worker.on("error",failed);
  worker.on("failed",failed);
  queue.on("error",failed);
  // The producer has offline buffering disabled. Schedule only after Redis is ready,
  // and reinstall idempotently when a disconnected producer reconnects.
  let jobs = Promise.resolve();
  const schedule = () => {
    jobs = jobs.then(async () => {
      await Promise.all([
        queue.upsertJobScheduler("review-sla",{every:300000},{name:"escalate"}),
        queue.upsertJobScheduler("memory-cleanup",{pattern:"0 3 * * *",tz:"UTC"},{name:"cleanup"}),
      ]);
    }).catch(failed);
  };
  if (config.DEPLOYMENT_PROFILE === "continuous") {
    producerConnection.on("ready",schedule);
    if (producerConnection.status === "ready") schedule();
  }
  const enqueue=(data:{scope:Scope;messageId:string})=>{
    void queue.add("extract",data,{jobId:"memory-"+data.messageId}).catch(failed);
  };
  appEvents.on("memory:extract",enqueue);
  return async()=>{
    appEvents.off("memory:extract",enqueue);
    producerConnection.off("ready",schedule);
    await jobs;
    await worker.close();
    await queue.close();
  };
}
