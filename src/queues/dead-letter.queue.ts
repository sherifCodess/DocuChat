import { Queue } from "bullmq";
import { queuePrefix } from "../lib/namespace";
import { producerConnection } from "./connection";

export const deadLetterQueue = new Queue("dead-letter", {
  connection: producerConnection,
  prefix: queuePrefix,
});
