import { config } from "../lib/config";
import { AppError } from "../lib/errors";

export const live=!!config.GEMINI_API_KEY && config.GEMINI_FREE_TIER_ONLY==="true";
export function aiAccess(id:string,enabled=live,allowed=config.GEMINI_DEMO_USER_IDS) {
  return !enabled ? "offline" : allowed.includes(id) ? "enabled" : "restricted";
}
export function mayIndex(id:string,synthetic:boolean) {
  return !live || (synthetic && aiAccess(id)==="enabled");
}
export function requireDemo(id:string) {
  if(aiAccess(id)==="restricted") throw new AppError("Restricted demonstration",403,"DEMO_ACCESS_REQUIRED");
}
