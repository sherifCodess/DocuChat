import { prisma } from "../lib/prisma";
import { cacheGetOrSet, cacheDel } from "../cache/cache";
import { CACHE_TTL } from "../cache/ttl";

// Never grant access solely from a Redis snapshot. A role change can race a
// cache fill or its invalidation may fail while Redis is disconnected.
async function loadPermissions(userId: string) {
  const roles = await prisma.userRole.findMany({
    where: { userId },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  return {
    roleIds: roles.map(r => r.roleId).sort(),
    permissions: [...new Set(roles.flatMap(r => r.role.permissions.map(p => p.permission.name)))],
  };
}

export async function getUserPermissions(userId: string): Promise<Set<string>> {
  const key = "permissions:" + userId;
  let loaded = false;
  const snapshot = await cacheGetOrSet(key, CACHE_TTL.USER_PERMISSIONS, () => {
    loaded = true;
    return loadPermissions(userId);
  });
  if (!loaded) {
    // Check effective grants in one statement, including changes inside a role.
    const grants = await prisma.$queryRaw<{ name: string }[]>`
      SELECT DISTINCT p."name" FROM "UserRole" u
      JOIN "RolePermission" r ON r."roleId" = u."roleId"
      JOIN "Permission" p ON p."id" = r."permissionId"
      WHERE u."userId" = ${userId}`;
    const current = new Set(grants.map(g => g.name));
    if (!Array.isArray(snapshot?.permissions) || current.size !== snapshot.permissions.length
      || !snapshot.permissions.every(p => current.has(p))) {
      await cacheDel(key);
      return current;
    }
  }
  return new Set(snapshot.permissions);
}
