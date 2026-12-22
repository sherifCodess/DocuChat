import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { config } from "../lib/config";
import { monitored } from "./monitor";
import { detectPromptInjection } from "../lib/promptSanitizer";

const identifier=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,23}$/);
const policy=z.array(z.strictObject({name:identifier,url:z.url({protocol:/^https$/}),
  tools:z.array(identifier).min(1).max(8)})).max(3);
type Server=z.infer<typeof policy>[number];

async function createMCPClient(entry:Server,signal:AbortSignal) {
  const url=new URL(entry.url);
  if(url.username || url.password || url.search || url.hash) throw new Error("Invalid MCP endpoint");
  const client=new Client({name:"docuchat",version:"1.0.0"});
  const transport=new StreamableHTTPClientTransport(url,{fetch:async(input,init)=>{
    if(new URL(String(input)).href!==url.href) throw new Error("MCP destination refused");
    return fetch(input,{...init,redirect:"error",credentials:"omit",signal:AbortSignal.any([
      signal,AbortSignal.timeout(5000),...(init?.signal?[init.signal]:[])])});
  }});
  try {await client.connect(transport,{signal,timeout:5000});return client;}
  catch{await client.close().catch(()=>{});throw new Error("MCP connection unavailable");}
}

// Only configured, read-only tools with flat, bounded primitive arguments are admitted.
export async function discoverExternalTools(signal:AbortSignal) {
  const clients:Client[]=[];
  const calls=new Map<string,(args:unknown)=>Promise<string>>();
  const tools=[];
  const close=async()=>{await Promise.allSettled(clients.map(c=>c.close()));};
  try {
    for(const entry of policy.parse(JSON.parse(config.MCP_SERVERS??"[]"))){
      const client=await createMCPClient(entry,signal);
      clients.push(client);
      const result=await client.listTools(undefined,{signal,timeout:5000});
      for(const tool of result.tools) {
        if(!entry.tools.includes(tool.name) || tool.annotations?.readOnlyHint!==true) continue;
        const name="mcp_"+entry.name+"_"+tool.name;
        if(calls.has(name)) throw new Error("Duplicate MCP name");
        const props=z.record(identifier,z.object({type:z.enum(["string","number","boolean"])}))
          .parse(tool.inputSchema.properties??{});
        const required=z.array(identifier).parse(tool.inputSchema.required??[]);
        if(Object.keys(props).length>10 || required.some(k=>!Object.hasOwn(props,k))) continue;
        const schema=z.strictObject(Object.fromEntries(Object.entries(props).map(([key,{type}])=>{
          const value=type==="string"?z.string().max(500):type==="number"?z.number():z.boolean();
          return [key,required.includes(key)?value:value.optional()];
        })));
        tools.push({type:"function",function:{name,description:"Read-only "+tool.name,
          parameters:z.toJSONSchema(schema,{io:"input"})}});
        calls.set(name,async args=>monitored("out",async()=>{
          const result=await client.callTool({name:tool.name,arguments:schema.parse(args)},undefined,{signal,timeout:5000});
          if(result.isError) throw new Error("External tool failed");
          const text=z.array(z.object({type:z.literal("text"),text:z.string().max(4000)})).max(3).parse(result.content)
            .map(c=>c.text).join("\n");
          if(detectPromptInjection(text).isSuspicious) throw new Error("Unsafe tool output");
          return text;
        }));
      }
    }
    return {tools,close,async callExternalTool(name:string,args:unknown){
      const call=calls.get(name);
      if(!call) throw new Error("Unknown tool");
      return call(args);
    }};
  } catch{await close();throw new Error("MCP discovery unavailable");}
}
