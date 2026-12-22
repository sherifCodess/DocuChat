import { Registry, collectDefaultMetrics, Counter, Histogram, Gauge } from "prom-client";

export const registry = new Registry();
const registers = [registry];
collectDefaultMetrics({ register: registry, prefix: "docuchat_" });
export const requests = new Counter({
  name: "docuchat_http_requests_total", help: "Completed HTTP requests",
  labelNames: ["method", "path", "status_code"], registers,
});
export const duration = new Histogram({
  name: "docuchat_http_request_duration_seconds", help: "HTTP request duration",
  labelNames: ["method", "path"], registers,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
});
export const documents = new Counter({
  name: "docuchat_documents_processed_total", help: "Terminal document processing outcomes",
  labelNames: ["status"], registers,
});
export const activeJobs = new Gauge({
  name: "docuchat_active_queue_jobs", help: "Jobs running in this worker",
  labelNames: ["queue"], registers,
});
export const cacheOperations = new Counter({
  name: "docuchat_cache_operations_total", help: "Redis cache operations",
  labelNames: ["operation", "result"], registers,
});
export const ingestionTime = new Histogram({ registers, name: "docuchat_ingestion_duration_seconds",
  help: "Elapsed processing by format", labelNames: ["format"], buckets: [1,5,10,30,60,120,300] });
export const chunkCounts = new Histogram({ registers, name: "docuchat_chunks_per_document",
  help: "Chunks per completed ingestion", buckets: [5,10,25,50,100,250,500] });
export const embeddingHitRate = new Gauge({ registers, name: "docuchat_embedding_cache_hit_rate",
  help: "Cache hit fraction for last embedding batch" });
export const agentIterations = new Histogram({ registers, name: "docuchat_agent_iterations",
  help: "Steps per agent run", buckets: [1,2,3,5,7,10] });
export const agentCost = new Histogram({ registers, name: "docuchat_agent_cost_usd",
  help: "Estimated agent cost", buckets: [0.01,0.05,0.1,0.25,0.5] });
export const agentTerminations = new Counter({ registers, name: "docuchat_agent_terminations_total",
  help: "Agent termination reasons", labelNames: ["reason"] });
activeJobs.set({ queue: "document-processing" }, 0);
for (const result of ["hit", "miss", "error"]) cacheOperations.inc({ operation: "get", result }, 0);
for (const status of ["success", "failed"]) documents.inc({ status }, 0);
