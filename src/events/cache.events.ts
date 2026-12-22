import { cacheDel } from "../cache/cache";

// Await once before publishing the event, even if a listener fails.
export const invalidatePermissions = (id: string) => cacheDel("permissions:" + id);
export const invalidateDocument = (id: string) => cacheDel("doc:" + id);
