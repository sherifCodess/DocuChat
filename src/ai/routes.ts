import type { Routes } from "./contracts";
import { config } from "../lib/config";
import { gemini } from "./gemini";

export const routes: Routes = {};
import { live } from "./access";
export { live };
if (live) {
  const key = config.GEMINI_API_KEY!;
  const fallback = gemini("gemini-3.1-flash-lite",key);
  const simple = [gemini("gemini-3.5-flash-lite",key),fallback];
  Object.assign(routes,{chat:simple,summary:simple,memory:simple,
    embedding:[gemini("gemini-embedding-001",key)],agent:[gemini("gemini-3.8-flash",key),fallback]});
}
