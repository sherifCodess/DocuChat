import { Router } from "express";
import { authenticate } from "../middleware/auth";
import { requirePermission } from "../middleware/authorize";
import { apiLimiter } from "../middleware/rateLimit";
import { prisma } from "../lib/prisma";
import { NotFoundError } from "../lib/errors";

const router=Router();
router.use(authenticate,apiLimiter,requirePermission("conversations:read"));
router.get("/",async(req,res)=>{
  const data=await prisma.memory.findMany({where:{userId:req.user!.id,OR:[{expiresAt:null},{expiresAt:{gt:new Date()}}]},
    orderBy:[{importance:"desc"},{id:"asc"}],take:200,
    select:{id:true,type:true,content:true,importance:true,expiresAt:true,createdAt:true}});
  res.set("Cache-Control","no-store").json({success:true,data});
});
router.delete("/:id",async(req,res)=>{
  const result=await prisma.memory.deleteMany({where:{id:req.params.id,userId:req.user!.id}});
  if(!result.count) throw new NotFoundError("Memory not found");
  res.json({success:true,data:{id:req.params.id}});
});
export default router;
