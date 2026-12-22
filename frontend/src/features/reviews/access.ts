import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { result, useSession, id } from "../../shared/session";
export const review = z.object({
  id,
  status: z.enum(["IN_REVIEW", "ESCALATED", "PENDING"]),
  priority: z.string(),
  confidence: z.number(),
  slaDeadline: z.string(),
  createdAt: z.string(),
});
export function useQueue() {
  const s = useSession();
  return useQuery({
    queryKey: ["reviews"],
    queryFn: ({ signal }) =>
      s.read("/reviews", result(z.array(review)), signal),
    refetchOnWindowFocus: true,
  });
}
