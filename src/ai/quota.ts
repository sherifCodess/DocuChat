import { deployment, guard, verifyStorage, limits, type Ledger } from "./ledger";
import { resetAt } from "./reconciliation";
import { evaluations } from "./evaluation";
import { live } from "./access";
import { cacheRedis } from "../cache/connection";
import { config } from "../lib/config";
import { keyPrefix } from "../lib/namespace";
import { AppError } from "../lib/errors";

export { limits, resetAt };
export type Model = keyof typeof limits;

// Each admission is consumed even on disconnect. No refunds for uncertain delivery.
// One bounded key per model, including the rolling window across midnight.
const admission = `
local t=redis.call('TIME')
local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
local midnight=tonumber(ARGV[1])
if now>=midnight then return -1 end
local raw=redis.call('GET',KEYS[1])
${guard}
local state=raw and cjson.decode(raw) or {day=midnight,total=0,entries={}}
if state.day>midnight then return -2 end
if state.day~=midnight then state.total=0 state.day=midnight end
local n,tokens=tonumber(ARGV[2]),tonumber(ARGV[3])
if state.total+n>tonumber(ARGV[6]) then return midnight-now end
local kept={}
for _,v in ipairs(state.entries) do
 if v[1]>now-60000 then
   table.insert(kept,v)
   n=n+v[2]
   tokens=tokens+v[3]
 end
end
if n>tonumber(ARGV[4]) or tokens>tonumber(ARGV[5]) then return kept[1][1]+60000-now end
local amount=tonumber(ARGV[2])
table.insert(kept,{now,amount,tonumber(ARGV[3])})
state.entries=kept
state.total=state.total+amount
local value=cjson.encode(state)
local expiry=midnight+60000
redis.call('SET',KEYS[1],value,'PXAT',expiry)
if identity~="" then
 redis.call('HSET',KEYS[2],KEYS[1],expiry,KEYS[1]..":copy",value)
end
return 0`;

export class QuotaError extends AppError {
  constructor(public waitMs: number) {
    super("AI quota unavailable until reset",429,"AI_QUOTA",{ retryAfter: Math.max(1,Math.ceil(waitMs/1000)) });
  }
}
export async function admit(model: Model, count: number, tokens: number) {
  return consume(model,count,tokens,live?deployment():undefined);
}
export async function consume(model: Model,count:number,tokens:number,ledger?:Ledger) {
  const cap = limits[model];
  if (!Number.isSafeInteger(count) || count<1 || count>Math.min(cap[0],cap[2]) ||
      !Number.isSafeInteger(tokens) || tokens<1 || tokens>cap[1]) {
    throw new AppError("AI input exceeds quota",413,"AI_INPUT_LIMIT");
  }
  try {
    const client=ledger?.client??cacheRedis;
    if(ledger) await verifyStorage(client);
    const [seconds] = await client.time();
    const day = resetAt(Number(seconds)*1000);
    // Live evaluation and applications sharing a project must share its ledger.
    const prefix=ledger?.root??keyPrefix;
    const key = prefix+"gemini:"+config.GEMINI_QUOTA_GROUP+":"+model;
    const wait = await client.eval(admission,2,key,prefix+"ledger",day,count,tokens,...cap,
      ledger?.identity??"",evaluations.getStore()?.id??"");
    if (typeof wait !== "number" || wait<0) throw new Error();
    if (wait) throw new QuotaError(wait);
  } catch (err) {
    if (err instanceof QuotaError) throw err;
    throw new AppError("AI quota service unavailable",503,"QUOTA_UNAVAILABLE");
  }
}
