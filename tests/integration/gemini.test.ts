import { it, expect, beforeAll, afterEach, afterAll, vi } from "vitest";
import { evaluation,evaluations } from "../../src/ai/evaluation";
import { gemini } from "../../src/ai/gemini";
import { cacheRedis } from "../../src/cache/connection";
import { cacheDelPatternStrict } from "../../src/cache/cache";
import { config } from "../../src/lib/config";
import { keyPrefix } from "../../src/lib/namespace";
import type { Request } from "../../src/ai/contracts";

vi.unmock("../../src/cache/connection");
const req:Request={messages:[{role:"system",content:"Help"},{role:"user",content:"Demo"}],temperature:0.1,maxTokens:100};
const signal=()=>AbortSignal.timeout(5000);
const usageMetadata={promptTokenCount:7,candidatesTokenCount:3,thoughtsTokenCount:1};
const answer=(part:object)=>Response.json({candidates:[{content:{role:"model",parts:[part]},finishReason:"STOP"}],usageMetadata});
function setup(...replies:Response[]) {
  const requests: {url:string;body:any}[]=[];
  vi.stubGlobal("fetch",async (url:unknown,opts:RequestInit)=>{
    requests.push({url:String(url),body:JSON.parse(String(opts.body))});
    return replies.shift()??Response.json({error:{code:500,message:"No response"}},{status:500});
  });
  return requests;
}
beforeAll(async()=>{await vi.waitFor(()=>expect(cacheRedis.status).toBe("ready"));});
afterEach(()=>vi.unstubAllGlobals());
afterAll(async()=>{await cacheDelPatternStrict("*");cacheRedis.disconnect();});
it("uses the installed SDK with mocked transport for structured outputs, tool calls and signature replay",async()=>{
  const calls=setup(answer({text:"[]"}),answer({functionCall:{name:"lookup",args:{q:"a"},id:"tool_1"},
    thoughtSignature:"opaque"}),answer({text:"done"}));
  const model=gemini("gemini-3.5-flash-lite","test");
  const result=await model.execute({...req,json:true},signal());
  expect(result.usage).toEqual({input:7,output:4});
  expect(calls[0].body.generationConfig.responseMimeType).toBe("application/json");
  expect(calls[0].url).toContain("https://generativelanguage.googleapis.com/");
  const tools=[{function:{name:"lookup",description:"Search",parameters:{type:"object",properties:{q:{type:"string"}}}}}];
  const fn=await model.execute({...req,tools},signal());
  expect(fn.calls?.[0]).toMatchObject({name:"lookup",signature:"opaque"});
  await model.execute({...req,tools,messages:[...req.messages,{role:"assistant",calls:fn.calls,content:""},
    {role:"tool",callId:fn.calls![0].id,content:"evidence"}]},signal());
  expect(calls[2].body.contents[1].parts[0].thoughtSignature).toBe("opaque");
  expect(calls[2].body.contents[2].parts[0].functionResponse.name).toBe("lookup");
});
it("sends 1536 dimensional retrieval batches and reserves each input",async()=>{
  const values=[3,4,...Array(1534).fill(0)];
  const calls=setup(Response.json({embeddings:[{values},{values}]}));
  const model=gemini("gemini-embedding-001","test");
  const result=await model.execute({...req,texts:["blue","green"],embeddingTask:"RETRIEVAL_DOCUMENT",maxTokens:0},signal());
  expect(result.embeddings?.[1].vector.slice(0,2)).toEqual([0.6,0.8]);
  expect(calls).toHaveLength(1);
  expect(calls[0].body.requests).toHaveLength(2);
  expect(calls[0].body.requests[0]).toMatchObject({taskType:"RETRIEVAL_DOCUMENT",outputDimensionality:1536});
  const state=await cacheRedis.get(keyPrefix+"gemini:"+config.GEMINI_QUOTA_GROUP+":"+model.name);
  expect(JSON.parse(state!).total).toBe(2);
});
it("bounds retries, charges every attempt, opens the circuit and honors cancellation",async()=>{
  const calls=setup();
  const model=gemini("gemini-3.1-flash-lite","test");
  for(let i=0;i<3;i++) await expect(model.execute(req,signal())).rejects.toMatchObject({code:"AI_TRANSIENT"});
  expect(calls).toHaveLength(3);
  const state=await cacheRedis.get(keyPrefix+"gemini:"+config.GEMINI_QUOTA_GROUP+":"+model.name);
  expect(JSON.parse(state!).total).toBe(3);
  await expect(gemini("gemini-3.8-flash","test").execute(req,AbortSignal.abort())).rejects.toThrow();
  expect(calls).toHaveLength(3);
});
it("dispatches once on simulated failure and never falls back during acceptance",async()=>{
  const calls=setup();
  const run=evaluation();
  await evaluations.run(run,async()=>{
    await expect(gemini("gemini-3.5-flash-lite","test").execute(req,signal())).rejects.toMatchObject({code:"EVALUATION_STOPPED"});
    expect(run.used["gemini-3.5-flash-lite"]).toBe(1);
    await expect(gemini("gemini-3.1-flash-lite","test").execute(req,signal())).rejects.toMatchObject({code:"EVALUATION_STOPPED"});
  });
  expect(calls).toHaveLength(1);
});
it("does not retry throttling or credential failures",async()=>{
  const calls=setup(...[429,403].map(code=>Response.json({error:{code,message:"generic"}},{status:code})));
  const model=gemini("gemini-3.8-flash","test");
  await expect(model.execute(req,signal())).rejects.toMatchObject({code:"AI_QUOTA"});
  await expect(model.execute(req,signal())).rejects.toMatchObject({code:"AI_REJECTED"});
  expect(calls).toHaveLength(2);
});
