import { randomUUID } from "node:crypto";
import { reconcileInterrupted } from "../../src/queues/maintenance";
import request from "supertest";
import { afterAll,beforeAll,it,expect,vi } from "vitest";
import app from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import { cacheRedis } from "../../src/cache/connection";
import { createAndLogin,bearer } from "../helpers/auth";
import { resetDatabase } from "../helpers/setup";

vi.unmock("../../src/cache/connection");
const endpoint="/api/v1/auth/permissions";
const read=(token:string)=>request(app).get(endpoint).set(bearer(token));
const account=async(email:string,role:string|null)=>{
  const {accessToken:token}=await createAndLogin(email,role);
  const {id}=await prisma.user.findUniqueOrThrow({where:{email}});
  return {token,id};
};
beforeAll(async()=>{await resetDatabase();});
const createdRoles:string[]=[];
afterAll(async()=>{
  await resetDatabase();
  await prisma.rolePermission.deleteMany({where:{roleId:{in:createdRoles}}});
  await prisma.role.deleteMany({where:{id:{in:createdRoles}}});
  cacheRedis.disconnect();
});
it("reconciles only stale zero-cost reservations exactly once",async()=>{
  const {id:userId}=await account("budget@example.test","member");
  const now=Date.now();
  const row={userId,action:"ai_reserved",costUsd:0,tokens:0,createdAt:new Date(now-301000)};
  await prisma.usageLog.createMany({data:[row,{...row,costUsd:1},{...row,createdAt:new Date(now)}]});
  expect((await reconcileInterrupted(now)).count).toBe(1);
  expect((await reconcileInterrupted(now)).count).toBe(0);
  expect(await prisma.usageLog.count({where:{userId,action:"ai_reserved"}})).toBe(2);
});
it("separates reviewer eligibility, custom grants and account tier",async()=>{
  await request(app).get(endpoint).expect(401);
  const member=await account("member@example.test","member");
  const admin=await account("admin@example.test","admin");
  const reviewRole=await prisma.role.create({data:{name:"moderator"}});
  createdRoles.push(reviewRole.id);
  const reviewer=await account("moderator@example.test","moderator");
  for(const user of [admin,reviewer]){
    const res=await read(user.token).expect(200);
    expect(res.body.data.reviewer).toBe(true);
  }
  const me=await read(member.token).query({userId:admin.id}).expect(200);
  expect(me.headers["cache-control"]).toContain("no-store");
  expect(me.body.data).toEqual({reviewer:false,permissions:expect.arrayContaining(["documents:read"]),aiAccess:"offline"});
  expect(me.body.data.permissions).not.toContain("roles:manage");
  const custom=await account("custom@example.test",null);
  expect((await read(custom.token)).body.data.permissions).toEqual([]);
  const role=await prisma.role.create({data:{name:"custom-"+randomUUID()}});
  createdRoles.push(role.id);
  const permission=await prisma.permission.findUniqueOrThrow({where:{name:"roles:manage"}});
  await prisma.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});
  await prisma.userRole.create({data:{userId:custom.id,roleId:role.id}});
  expect((await read(custom.token)).body.data).toEqual({reviewer:false,permissions:["roles:manage"],aiAccess:"offline"});
  await request(app).get("/api/v1/admin/roles").set(bearer(custom.token)).expect(200);
  await prisma.rolePermission.deleteMany({where:{roleId:role.id}});
  expect((await read(custom.token)).body.data.permissions).toEqual([]);
  await request(app).get("/api/v1/admin/roles").set(bearer(custom.token)).expect(403);
});
it("rechecks bindings on cache hits and keeps per-message references separate",async()=>{
  const owner=await account("owner@example.test","member");
  const other=await account("other@example.test","member");
  const make=(userId:string)=>prisma.document.create({data:{title:"Guide",userId,content:"Synthetic"}});
  const doc=await make(owner.id), foreign=await make(other.id);
  const create=(title:string,documentId?:string)=>prisma.conversation.create({data:{userId:owner.id,title,documentId}});
  await create("bound",doc.id);
  await create("foreign",foreign.id);
  const general=await create("general");
  await prisma.message.create({data:{conversationId:general.id,role:"user",documentId:doc.id,content:"Read"}});
  const rows=async()=> (await request(app).get("/api/v1/conversations").set(bearer(owner.token)).expect(200)).body.data;
  expect(await rows()).toEqual(expect.arrayContaining([
    expect.objectContaining({title:"general",documentId:null,documentTitle:null}),
    expect.objectContaining({title:"foreign",documentId:null,documentTitle:null}),
    expect.objectContaining({title:"bound",documentId:doc.id,documentTitle:doc.title})]));
  await prisma.document.update({where:{id:doc.id},data:{deletedAt:new Date()}});
  expect(await rows()).toContainEqual(expect.objectContaining({title:"bound",documentId:null,documentTitle:null}));
  expect((await request(app).get("/api/v1/conversations").set(bearer(other.token)).expect(200)).body.data).toEqual([]);
});
