import { GoogleGenAI, type Content, type Part } from "@google/genai";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Provider, Request, Response } from "./contracts";
import { countAttempt,isEvaluation } from "./evaluation";
import { admit, QuotaError, type Model } from "./quota";
import { AppError } from "../lib/errors";

export function normalize(values?: number[]) {
  if (values?.length !== 1536 || !values.every(Number.isFinite)) throw new Error("Invalid vector");
  const norm = Math.hypot(...values);
  if (!Number.isFinite(norm) || !norm) throw new Error("Invalid norm");
  return values.map(x=>x/norm);
}

function conversation(request: Request) {
  const names = new Map<string,string>();
  const contents: Content[] = [];
  for (const message of request.messages) {
    if (message.role === "system") continue;
    const parts: Part[] = [];
    if (message.role === "tool") {
      const id = message.callId;
      if (!id || !names.has(id)) throw new Error("Missing function call");
      parts.push({functionResponse:{id,name:names.get(id),response:{result:message.content}}});
    } else {
      if (message.content) parts.push({text:message.content});
      for (const call of message.calls ?? []) {
        names.set(call.id,call.name);
        parts.push({functionCall:{id:call.id,name:call.name,args:call.arguments as Record<string,unknown>},
          thoughtSignature:call.signature});
      }
    }
    const role = message.role==="assistant" ? "model" : "user";
    if (message.role==="tool" && contents.at(-1)?.role==="user") contents.at(-1)!.parts!.push(...parts);
    else contents.push({role,parts});
  }
  return contents;
}

export function gemini(name: Model, key: string): Provider {
  const client = new GoogleGenAI({apiKey:key,vertexai:false,
    httpOptions:{baseUrl:"https://generativelanguage.googleapis.com",timeout:20000,retryOptions:{attempts:1}}});
  let failures=0, reopen=0;
  async function perform(req: Request, signal: AbortSignal): Promise<Response> {
    if (req.texts) {
      const result = await client.models.embedContent({model:name, contents:req.texts,
        config:{taskType:req.embeddingTask,outputDimensionality:1536,abortSignal:signal}});
      if (result.embeddings?.length!==req.texts.length) throw new Error("Incomplete vector response");
      return {embeddings:result.embeddings.map((e,index)=>({index,vector:normalize(e.values)})),
        usage:{input:result.metadata?.billableCharacterCount ?? req.texts.reduce((n,t)=>n+Buffer.byteLength(t),0),output:0}};
    }
    const declarations=req.tools?.map(t=>{
      const f=(t as {function:{name:string;description:string;parameters:object}}).function;
      return {name:f.name,description:f.description,parametersJsonSchema:f.parameters};
    });
    const result=await client.models.generateContent({model:name,contents:conversation(req),config:{
      systemInstruction:req.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n"),
      maxOutputTokens:req.maxTokens,temperature:req.temperature,abortSignal:signal,
      ...(req.json ? {responseMimeType:"application/json"} : {}),
      ...(declarations?.length ? {tools:[{functionDeclarations:declarations}],toolConfig:{functionCallingConfig:{
        mode:"ANY" as import("@google/genai").FunctionCallingConfigMode}}} : {}),
    }});
    const candidate=result.candidates?.[0];
    if (!candidate?.content?.parts || (candidate.finishReason && candidate.finishReason!=="STOP"))
      throw new AppError("Incomplete or blocked response",502,"AI_BLOCKED");
    const parts=candidate.content.parts;
    const usage=result.usageMetadata;
    return {content:parts.filter(p=>!p.thought).map(p=>p.text??"").join(""),
      calls:parts.flatMap(p=>p.functionCall?.name ? [{name:p.functionCall.name,arguments:p.functionCall.args??{},
        id:p.functionCall.id??randomUUID(),signature:p.thoughtSignature}] : []),
      usage:{input:usage?.promptTokenCount??0,output:(usage?.candidatesTokenCount??0)+(usage?.thoughtsTokenCount??0)}};
  }
  return {
    name, profile:name==="gemini-embedding-001" ? name+"-1536-v1" : undefined,
    inputPerMillion:0,outputPerMillion:0,
    upperBound(req){return {input:Buffer.byteLength(JSON.stringify(req))+256,output:req.maxTokens};},
    async execute(req, signal) {
      if (Date.now()<reopen) throw new AppError("AI circuit open",503,"AI_TRANSIENT");
      const bound=this.upperBound(req);
      for(let attempt=0;attempt<2;attempt++){
        signal.throwIfAborted();
        await admit(name,req.texts?.length??1,bound.input+bound.output);
        signal.throwIfAborted();
        try {
          countAttempt(name,req.texts?.length??1);
          const result=await perform(req,signal);
          failures=0;
          return result;
        } catch(error) {
          signal.throwIfAborted();
          if(isEvaluation()) throw new AppError("Evaluation failed",502,"EVALUATION_STOPPED");
          if(error instanceof AppError) throw error;
          const status=Number((error as {status?:number})?.status);
          if(status===429) throw new QuotaError(60000);
          if(status>=400 && status<500 && status!==408)
            throw new AppError("Provider rejected request",502,"AI_REJECTED");
          if(++failures>=3){reopen=Date.now()+30000;break;}
          if(attempt===0) await delay(250,undefined,{signal});
        }
      }
      throw new AppError("AI provider unavailable",503,"AI_TRANSIENT");
    },
  };
}
