import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { result, useSession } from "../../shared/session";
const roles = z.array(
  z.object({
    name: z.string(),
    description: z.string().nullable(),
    userCount: z.number(),
    isDefault: z.boolean(),
    permissions: z.array(z.string()),
  }),
);
export function useRoles() {
  const s = useSession();
  return useQuery({
    queryKey: ["roles"],
    queryFn: ({ signal }) => s.read("/admin/roles", result(roles), signal),
    refetchOnWindowFocus: true,
  });
}
