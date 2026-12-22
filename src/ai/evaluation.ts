import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { AppError } from "../lib/errors";
import type { Model } from "./quota";

export const envelope = {
  "gemini-embedding-001": 7, "gemini-3.5-flash-lite": 3,
  "gemini-3.8-flash": 3, "gemini-3.1-flash-lite": 0,
} as const;
export function evaluation() {
  return {id:randomUUID(),used:{"gemini-embedding-001":0,"gemini-3.5-flash-lite":0,
    "gemini-3.8-flash":0,"gemini-3.1-flash-lite":0},stopped:false};
}
export const evaluations=new AsyncLocalStorage<ReturnType<typeof evaluation>>();
export const isEvaluation=()=>!!evaluations.getStore();
export function countAttempt(name:Model,n:number) {
  const run=evaluations.getStore();
  if(!run) return;
  if(run.stopped || n!==1 || run.used[name]>=envelope[name]) {
    run.stopped=true;
    throw new AppError("Evaluation stopped",503,"EVALUATION_STOPPED");
  }
  run.used[name]++;
}
