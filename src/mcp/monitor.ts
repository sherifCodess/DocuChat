import { Counter } from "prom-client";
import { registry } from "../lib/metrics";
import { logger } from "../lib/logger";
const counter=new Counter({name:"docuchat_mcp_calls_total",help:"Model Context Protocol operations",
  labelNames:["direction","outcome"],registers:[registry]});

export async function monitored<T>(direction:"in"|"out",fn:()=>Promise<T>) {
  let outcome="failed";
  try {const value=await fn();outcome="ok";return value;}
  finally{
    counter.inc({direction,outcome});
    logger.info("mcp:call",{source:"mcp",direction,outcome});
  }
}
