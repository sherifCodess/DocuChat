import IORedis, { type RedisOptions } from "ioredis";
import { isIP } from "node:net";
import { config } from "./config";

type Role = "worker" | "producer" | "cache" | "ledger";
export function redisOptions(role:Role, settings=config):RedisOptions {
  const worker = role==="worker";
  const [host,port,username,password,tls] = role==="ledger"
    ? [settings.GEMINI_LEDGER_HOST,settings.GEMINI_LEDGER_PORT,settings.GEMINI_LEDGER_USERNAME,
       settings.GEMINI_LEDGER_PASSWORD,settings.GEMINI_LEDGER_TLS] as const
    : [settings.REDIS_HOST,settings.REDIS_PORT,settings.REDIS_USERNAME,settings.REDIS_PASSWORD,settings.REDIS_TLS] as const;
  if(!host || !port) throw new Error("Redis endpoint unavailable");
  return {
    host,port,username,password,
    ...(tls ? {tls:{rejectUnauthorized:true, minVersion:"TLSv1.2" as const,
      ...(isIP(host)?{}:{servername:host})}} : {}),
    connectTimeout:3000,
    enableOfflineQueue:worker,
    maxRetriesPerRequest:worker?null:1,
    ...(worker?{}:{commandTimeout:role==="cache"?1500:3000,autoResendUnfulfilledCommands:false}),
    retryStrategy:times=>Math.min(100*times,2000),
  };
}
export function connectRedis(role:Role) {
  const client=new IORedis(redisOptions(role));
  let reported=false;
  client.on("error",()=>{
    if(!reported) process.stderr.write(JSON.stringify({level:"warn",message:"Redis unavailable",role})+"\n");
    reported=true;
  });
  client.on("ready",()=>{reported=false;});
  return client;
}
