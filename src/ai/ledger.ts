import type Redis from "ioredis";
import { connectRedis } from "../lib/redis";
import { config } from "../lib/config";
import { envelope } from "./evaluation";
import { resetAt, type Evidence } from "./reconciliation";

export const limits = {
  "gemini-3.8-flash": config.GEMINI_FLASH_38_LIMITS,
  "gemini-3.5-flash-lite": config.GEMINI_LITE_35_LIMITS,
  "gemini-3.1-flash-lite": config.GEMINI_LITE_31_LIMITS,
  "gemini-embedding-001": config.GEMINI_EMBEDDING_LIMITS,
} as const;

export type Ledger = {client:Redis, identity:string, root:string};
let dedicated: Redis | undefined;
export function deployment(): Ledger {
  if(!config.GEMINI_LEDGER_ID) throw new Error("Ledger identity required");
  return {client:dedicated??=connectRedis("ledger"),
    identity:config.GEMINI_LEDGER_ID+":"+config.GEMINI_QUOTA_GROUP,root:"docuchat:"};
}
export function disconnectLedger() { dedicated?.disconnect(); }

export async function verifyStorage(redis:Redis) {
  const [settings,info]=await Promise.all([
    redis.config("GET","appendonly","appendfsync","maxmemory-policy","no-appendfsync-on-rewrite"),
    redis.info("persistence"),
  ]);
  const pairs=new Map<string,string>();
  for(let i=0;i<settings.length;i+=2) pairs.set(settings[i],settings[i+1]);
  if(pairs.get("appendonly")!=="yes" || pairs.get("appendfsync")!=="always" ||
    pairs.get("maxmemory-policy")!=="noeviction" || pairs.get("no-appendfsync-on-rewrite")!=="no" ||
    !/^aof_enabled:1\r?$/m.test(info) || !/^aof_last_write_status:ok\r?$/m.test(info))
    throw new Error("Unsafe quota storage");
}

// Only first enrollment can seed verified prior charges. An evaluation may
// lease the exact untouched snapshot, never rewrite or merge existing usage.
export async function prepare(ledger:Ledger,evidence:number|Evidence,run?:string) {
  const {client,identity,root}=ledger;
  await verifyStorage(client);
  const {verifiedAt,prior}=typeof evidence==="number" ? {verifiedAt:evidence} : evidence;
  if(!Number.isSafeInteger(verifiedAt)) throw new Error("Invalid reconciliation time");
  const day=resetAt(verifiedAt);
  const models=Object.keys(envelope) as (keyof typeof envelope)[];
  const keys=models.map(model=>root+"gemini:"+config.GEMINI_QUOTA_GROUP+":"+model);
  const initial=models.map(model=>{
    const total=prior===undefined ? 0 : prior[model];
    const [rpm,,rpd]=limits[model];
    if(!Number.isSafeInteger(total) || total<0 || total>rpd-envelope[model] ||
        (run && envelope[model]>rpm)) throw new Error("Insufficient evaluation headroom");
    return total ? JSON.stringify({day,total,entries:[]}) : "";
  });
  const ok=await client.eval(`
    local t=redis.call("TIME")
    local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
    local age=now-tonumber(ARGV[2])
    local midnight=tonumber(ARGV[5])
    if age<0 or age>300000 or midnight<=now then return 0 end
    if ARGV[3]=="" then
      if redis.call("EXISTS",KEYS[1])==1 or (ARGV[4]=="live" and redis.call("DBSIZE")~=0) then return 0 end
      for i=2,#KEYS do if redis.call("EXISTS",KEYS[i])~=0 then return 0 end end
      local fields={"id",ARGV[1],"lease","","until",0}
      for i=2,#KEYS do
        local initial=ARGV[i+4]
        local expiry=0
        if initial~="" then
          expiry=midnight+60000
          redis.call("SET",KEYS[i],initial,"PXAT",expiry)
          table.insert(fields,KEYS[i]..":copy")
          table.insert(fields,initial)
        end
        table.insert(fields,KEYS[i])
        table.insert(fields,expiry)
      end
      redis.call("HSET",KEYS[1],unpack(fields))
    else
      local lease=tonumber(redis.call("HGET",KEYS[1],"until"))
      if redis.call("HGET",KEYS[1],"id")~=ARGV[1] or redis.call("PTTL",KEYS[1])~=-1 or
         not lease or lease>now or (ARGV[4]=="live" and midnight<=now+600000) then return 0 end
      for i=2,#KEYS do
        local initial=ARGV[i+4]
        local expiry=tonumber(redis.call("HGET",KEYS[1],KEYS[i]))
        local raw=redis.call("GET",KEYS[i])
        if not expiry then return 0 end
        if initial=="" then
          if raw or expiry>now then return 0 end
        elseif raw~=initial or redis.call("HGET",KEYS[1],KEYS[i]..":copy")~=initial or
               expiry~=midnight+60000 or redis.call("PEXPIRETIME",KEYS[i])~=expiry then return 0 end
      end
      redis.call("HSET",KEYS[1],"lease",ARGV[3],"until",now+600000)
    end
    return 1`,1+keys.length,root+"ledger",...keys,identity,verifiedAt,run??"",root==="docuchat:"?"live":"test",day,...initial);
  if(ok!==1) throw new Error("Reconciliation required");
}

// Snapshot and absolute expiry are updated in the same script as consumption.
// A missing field is different from the initial zero marker.
export const guard=`
local identity=ARGV[7]
if identity~="" then
 local function read(k) return redis.call('HGET',KEYS[2],k) end
 if read("id")~=identity or redis.call("PTTL",KEYS[2])~=-1 then return -2 end
 local expiry=tonumber(read(KEYS[1]))
 local lease=tonumber(read("until"))
 if not expiry or not lease or (lease>now and (ARGV[8]=="" or read("lease")~=ARGV[8]))
    or (lease<=now and ARGV[8]~="") then return -2 end
 if raw then
   if read(KEYS[1]..":copy")~=raw or redis.call("PEXPIRETIME",KEYS[1])~=expiry then return -2 end
 elseif now<expiry then return -2 end
end`;
