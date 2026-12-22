import { randomUUID, randomBytes } from "node:crypto";
import Redis from "ioredis";
import { afterAll,beforeAll,expect,it,vi } from "vitest";
import { keyPrefix } from "../../src/lib/namespace";
import { cacheRedis } from "../../src/cache/connection";
import { ceiling,quotaFields } from "../../src/ai/limits";
import { prepare,verifyStorage } from "../../src/ai/ledger";
import { reconciliation,resetAt } from "../../src/ai/reconciliation";
import { consume,limits } from "../../src/ai/quota";
import { countAttempt,evaluation,evaluations,envelope } from "../../src/ai/evaluation";
import { config,validRedis } from "../../src/lib/config";
import { redisOptions } from "../../src/lib/redis";
import { aiAccess } from "../../src/ai/access";

vi.unmock("../../src/cache/connection");
const root=keyPrefix+"durability:";
const ledger={client:cacheRedis,identity:randomUUID(),root};
const model="gemini-3.8-flash";
const key=root+"gemini:"+config.GEMINI_QUOTA_GROUP+":"+model;
const unavailable={code:"QUOTA_UNAVAILABLE"};
beforeAll(async()=>{
  if(cacheRedis.status!=="ready") await new Promise(resolve=>cacheRedis.once("ready",resolve));
});
afterAll(()=>{cacheRedis.disconnect();});

const daily={
  "gemini-3.5-flash-lite":5, "gemini-3.8-flash":13,
  "gemini-3.1-flash-lite":0, "gemini-embedding-001":2,
};
const frozen={
  GEMINI_RECONCILIATION:"verified-frozen-exclusive-free-project",
  GEMINI_FROZEN_SINCE:"2026-03-08T07:59:30Z",
  GEMINI_RECONCILED_AT:"2026-03-08T08:00:30Z",
};
it("requires a verified quiet minute and a Pacific reset or complete daily bounds",()=>{
  const at=Date.parse(frozen.GEMINI_RECONCILED_AT);
  expect(reconciliation(frozen)).toEqual({verifiedAt:at});
  expect(reconciliation({GEMINI_RECONCILIATION:"verified-unused-exclusive-free-project",
    GEMINI_RECONCILED_AT:frozen.GEMINI_RECONCILED_AT})).toEqual({verifiedAt:at});
  expect(()=>reconciliation({...frozen,GEMINI_RECONCILIATION:""})).toThrow();
  expect(()=>reconciliation({...frozen,GEMINI_RECONCILED_AT:"2026-03-08T08:00:29Z"})).toThrow();
  expect(()=>reconciliation({...frozen,GEMINI_RECONCILED_AT:"2026-03-08T08:00:30"})).toThrow();
  const sameDay={...frozen,GEMINI_FROZEN_SINCE:"2026-03-08T08:00:30Z",
    GEMINI_RECONCILED_AT:"2026-03-08T08:03:00Z"};
  expect(()=>reconciliation(sameDay)).toThrow();
  const bounded=(value:string)=>reconciliation({...sameDay,GEMINI_DAILY_UPPER_BOUNDS:value});
  expect(bounded(JSON.stringify(daily)).prior).toEqual(daily);
  for(const invalid of ["{}",JSON.stringify({...daily,[model]:null}),JSON.stringify({...daily,[model]:-1}),
      JSON.stringify({...daily,[model]:1.2}),JSON.stringify({...daily,unknown:1}),
      JSON.stringify({...daily,[model]:undefined}),JSON.stringify(daily).replace("{",`{"${model}":9,`)])
    expect(()=>bounded(invalid)).toThrow();
});

it("charges prior bounds once, enforces the envelope and refuses changed snapshots",async()=>{
  const target={...ledger,root:root+randomUUID()+":"};
  const counter=target.root+"gemini:"+config.GEMINI_QUOTA_GROUP+":"+model;
  const [sec]=await cacheRedis.time();
  const at=Number(sec)*1000;
  const evidence={verifiedAt:at,prior:daily};
  const run=evaluation();
  await expect(prepare(target,{...evidence,verifiedAt:at+60_000})).rejects.toThrow();
  await expect(prepare(target,{...evidence,verifiedAt:at-300_001})).rejects.toThrow();
  await expect(prepare(target,{...evidence,prior:{...daily,[model]:14}})).rejects.toThrow();
  expect(await cacheRedis.exists(counter)).toBe(0);
  await prepare(target,evidence);
  const seeded=await cacheRedis.get(counter);
  expect(JSON.parse(seeded!)).toEqual({day:resetAt(at),total:13,entries:[]});
  expect(Number(await cacheRedis.call("PEXPIRETIME",counter))).toBe(resetAt(at)+60_000);
  await expect(prepare(target,evidence)).rejects.toThrow();
  await expect(prepare(target,at,run.id)).rejects.toThrow();
  await expect(prepare(target,{...evidence,prior:{...daily,[model]:12}},run.id)).rejects.toThrow();
  expect(await cacheRedis.get(counter)).toBe(seeded);
  await prepare(target,evidence,run.id);
  await expect(consume(model,1,10,target)).rejects.toMatchObject(unavailable);
  await evaluations.run(run,async()=>{
    for(let i=0;i<3;i++) await consume(model,1,10,target);
    await expect(consume(model,1,10,target)).rejects.toMatchObject({code:"AI_QUOTA"});
    expect(JSON.parse((await cacheRedis.get(counter))!).total).toBe(16);
  });
});

it("bounds every override without changing the key namespace",async()=>{
  expect(Object.values(quotaFields).map(field=>field.parse(undefined)))
    .toEqual([[4,200000,16],[12,200000,400],[12,200000,400],[80,24000,800]]);
  const schema=ceiling(4,200000,16);
  for(const raw of ["4,200000,200","5,1,1","1,200001,1","0,1,1","1.0,3,1","1,1,","4,2,16","1e2,3,1","-1,1,1"])
    expect(schema.safeParse(raw).success).toBe(false);
  expect(schema.parse("1,500,3")).toEqual([1,500,3]);
  await expect(consume(model,5,1,ledger)).rejects.toMatchObject({code:"AI_INPUT_LIMIT"});
});
it("requires durable storage and fresh explicit enrollment, fences other consumers and survives reconnect",async()=>{
  await verifyStorage(cacheRedis);
  await expect(consume(model,1,1,ledger)).rejects.toMatchObject(unavailable);
  await expect(prepare(ledger,Date.now()-360000)).rejects.toThrow();
  await prepare(ledger,Date.now()-2000);
  await expect(prepare(ledger,Date.now()-2000)).rejects.toThrow();
  const run=evaluation();
  await prepare(ledger,Date.now()-2000,run.id);
  await expect(prepare(ledger,Date.now()-2000,evaluation().id)).rejects.toThrow();
  await expect(consume(model,1,1,ledger)).rejects.toMatchObject(unavailable);
  await evaluations.run(run,async()=>{
    await expect(consume(model,1,1,{...ledger,identity:randomUUID()})).rejects.toMatchObject(unavailable);
    const peer=cacheRedis.duplicate({lazyConnect:true});
    try {
      await peer.connect();
      const results=await Promise.allSettled(Array.from({length:12},(_,i)=>
        consume(model,1,10,{...ledger,client:i%2?peer:cacheRedis})));
      expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(4);
      expect(JSON.parse((await peer.get(key))!).total).toBe(4);
      const old=limits[model][2];
      try{
        limits[model][2]=3;
        await expect(consume(model,1,2,ledger)).rejects.toMatchObject({code:"AI_QUOTA"});
      } finally { limits[model][2]=old; }
    } finally {peer.disconnect();}
    // Simulate an unexpected reset only on this isolated test key.
    await cacheRedis.set(key,"{}","KEEPTTL");
    await expect(consume(model,1,2,ledger)).rejects.toMatchObject(unavailable);
    await cacheRedis.pexpire(key,1);
    await new Promise(resolve=>setTimeout(resolve,20));
    await expect(consume(model,1,2,ledger)).rejects.toMatchObject(unavailable);
    await cacheRedis.hset(root+"ledger",key,Date.now()-2000);
    await consume(model,1,2,ledger);
    expect(JSON.parse((await cacheRedis.get(key))!).total).toBe(1);
  });
});
it("denies unsafe storage and closed connections",async()=>{
  const peer=cacheRedis.duplicate({lazyConnect:true});
  await peer.connect();
  vi.spyOn(peer,"info").mockResolvedValueOnce("aof_enabled:0");
  await expect(verifyStorage(peer)).rejects.toThrow("Unsafe");
  peer.disconnect();
  await expect(consume(model,1,1,{...ledger,client:peer})).rejects.toMatchObject(unavailable);
});
it("requires secure managed credentials and separates worker and request semantics",async()=>{
  expect(validRedis("example.invalid",false,"u","x")).toBe(false);
  expect(validRedis("localhost",false,"u")).toBe(false);
  expect(validRedis("example.invalid",true,"u","x")).toBe(true);
  expect(redisOptions("worker").maxRetriesPerRequest).toBeNull();
  expect(redisOptions("producer").enableOfflineQueue).toBe(false);
  expect(redisOptions("ledger",{...config,GEMINI_LEDGER_HOST:"example.invalid",GEMINI_LEDGER_PORT:6380,
    GEMINI_LEDGER_TLS:true}).tls).toMatchObject({servername:"example.invalid",rejectUnauthorized:true});
  const username="fixture-"+randomUUID(), password=randomBytes(32).toString("hex");
  await cacheRedis.acl("SETUSER",username,"on",">"+password,"+ping","+info","+client");
  for(const correct of [false,true]){
    const peer=new Redis({...redisOptions("cache"),username,password:correct?password:randomUUID(),lazyConnect:true,
      retryStrategy:()=>null});
    peer.on("error",()=>{});
    try{
      if(correct){await peer.connect();expect(await peer.ping()).toBe("PONG");}
      else await expect(peer.connect()).rejects.toThrow();
    }finally{peer.disconnect();}
  }
});
it("limits synthetic users and counts every evaluation dispatch with no fallback",()=>{
  expect(aiAccess("x",true,[])).toBe("restricted");
  expect(aiAccess("x",true,["x"])).toBe("enabled");
  expect(aiAccess("x",false,["x"])).toBe("offline");
  const run=evaluation();
  evaluations.run(run,()=>{
    for(let i=0;i<envelope[model];i++) countAttempt(model,1);
    expect(()=>countAttempt(model,1)).toThrow();
    expect(()=>countAttempt("gemini-embedding-001",1)).toThrow();
  });
  evaluations.run(evaluation(),()=>expect(()=>countAttempt("gemini-3.1-flash-lite",1)).toThrow());
  evaluations.run(evaluation(),()=>expect(()=>countAttempt("gemini-embedding-001",2)).toThrow());
});
