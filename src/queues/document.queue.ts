import { requestContext } from "../lib/requestContext";
import { Queue } from "bullmq";
import { queuePrefix } from "../lib/namespace";
import { producerConnection } from "./connection";
import { appEvents } from "../lib/events";

export const documentQueue = new Queue("document-processing", {
  connection: producerConnection,
  prefix: queuePrefix,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 2000,
    },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
});

export async function queueDocumentForProcessing(
  documentId: string,
  userId: string,
  revision = 1,
) {
  const job = await documentQueue.add("process-document", {
    documentId,
    userId, revision,
    correlationId: requestContext.getStore(),
    queuedAt: Date.now(),
  }, { jobId: revision === 1 ? documentId : documentId + "-r" + revision }).catch(error => {
    appEvents.emit("queue:recheck");
    throw error;
  });
  return job.id;
}
