import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { result, useSession } from "./session";
const grants = result(
  z.object({
    permissions: z.array(z.string().min(1)),
    reviewer: z.boolean(),
    researchEnabled: z.boolean().default(true),
    aiAccess: z.enum(["offline", "restricted", "enabled"]),
  }),
);
export function useAccess() {
  const session = useSession();
  return useQuery({
    queryKey: ["permissions"],
    queryFn: ({ signal }) => session.read("/auth/permissions", grants, signal),
    refetchOnWindowFocus: "always",
    refetchInterval: 60000,
    retry: false,
  });
}
