import { z } from "zod";

// RPM, TPM, RPD. A smaller daily allowance may bind before the minute limit.
export function ceiling(rpm:number,tpm:number,rpd:number) {
  const max = [rpm,tpm,rpd] as const;
  return z.string().regex(/^[1-9]\d{0,5},[1-9]\d{0,5},[1-9]\d{0,5}$/)
    .default(max.join(",")).transform(raw => raw.split(",").map(Number) as [number,number,number])
    .refine(values => values.every((v,i) => v<=max[i]) && values[1]>=Math.min(values[0],values[2]));
}
export const quotaFields = {
  GEMINI_FLASH_38_LIMITS: ceiling(4,200000,16),
  GEMINI_LITE_35_LIMITS: ceiling(12,200000,400),
  GEMINI_LITE_31_LIMITS: ceiling(12,200000,400),
  GEMINI_EMBEDDING_LIMITS: ceiling(80,24000,800),
};
