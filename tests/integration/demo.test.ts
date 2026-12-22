import { expect,it,vi } from "vitest";
import request from "supertest";
import { config } from "../../src/lib/config";
import { mayIndex,requireDemo } from "../../src/ai/access";
import { mcpComplete } from "../../src/services/mcp.service";
import { embed } from "../../src/services/embedding.service";
import { extractInteraction } from "../../src/services/memory.service";
import { createAndLogin,bearer } from "../helpers/auth";
import { resetDatabase } from "../helpers/setup";
import app from "../../src/app";

vi.mock("../../src/lib/config",async load=>{
  const actual=await load<typeof import("../../src/lib/config")>();
  return {...actual,config:{...actual.config,GEMINI_API_KEY:"simulated",GEMINI_FREE_TIER_ONLY:"true"}};
});
vi.mock("../../src/ai/routes",()=>({live:true,routes:{agent:[{}],embedding:[{}],memory:[{}],chat:[{}]}}));

it("checks authenticated identity even with consent, and excludes unapproved ingestion and memory",async()=>{
  await resetDatabase();
  const {accessToken}=await createAndLogin("denied@example.test");
  const me=await request(app).get("/api/v1/auth/permissions").set(bearer(accessToken)).expect(200);
  expect(me.body.data.aiAccess).toBe("restricted");
  const ask=()=>request(app).post("/api/v1/agent/research").set(bearer(accessToken));
  await ask().send({question:"Find the lanterns"}).expect(403);
  const blocked=await ask().set("X-DocuChat-Demo","synthetic").send({question:"Find the lanterns"}).expect(403);
  expect(JSON.stringify(blocked.body)).toContain("DEMO_ACCESS_REQUIRED");
  const scope={userId:"unapproved",correlationId:"demo"};
  await expect(embed(scope,["synthetic"])).rejects.toMatchObject({code:"DEMO_ACCESS_REQUIRED"});
  for(const task of ["memory","agent","chat","summary","embedding"] as const)
    await expect(mcpComplete(scope,task,{})).rejects.toMatchObject({code:"DEMO_ACCESS_REQUIRED"});
  await expect(extractInteraction(scope,"unknown")).resolves.toBeUndefined();
  expect(mayIndex(scope.userId,true)).toBe(false);
  config.GEMINI_DEMO_USER_IDS.push(scope.userId);
  expect(mayIndex(scope.userId,false)).toBe(false);
  expect(mayIndex(scope.userId,true)).toBe(true);
  expect(()=>requireDemo(scope.userId)).not.toThrow();
  config.GEMINI_DEMO_USER_IDS.pop();
  expect(()=>requireDemo(scope.userId)).toThrow();
});
