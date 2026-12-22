import { connectRedis } from "../lib/redis";

export const cacheRedis = connectRedis("cache");
