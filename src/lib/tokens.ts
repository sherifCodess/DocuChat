import jwt from "jsonwebtoken";
import crypto from "crypto";

import { config } from "./config";
const ACCESS_SECRET = config.JWT_ACCESS_SECRET;
const REFRESH_SECRET = config.JWT_REFRESH_SECRET;
function seconds(value: string) {
  const unit = value.slice(-1) as "s" | "m" | "h" | "d";
  return Number(value.slice(0, -1)) * { s: 1, m: 60, h: 3600, d: 86400 }[unit];
}
const accessSeconds = seconds(config.JWT_EXPIRES_IN);
export const refreshSeconds = seconds(config.REFRESH_TOKEN_EXPIRES_IN);

// These should never be the same value.
// If they were, a refresh token could be used as an access token.

interface TokenPayload {
  sub: string; // User ID
  role: string; // User role/tier
  type: "access" | "refresh";
}

export function generateAccessToken(user: { id: string; tier: string }) {
  return jwt.sign(
    { sub: user.id, role: user.tier, type: "access" },
    ACCESS_SECRET,
    { expiresIn: accessSeconds },
  );
}

export function generateRefreshToken(user: { id: string; tier: string }) {
  // jwtid makes every refresh token unique, even for the same user in the same second.
  // Refresh tokens are stored (hashed) in a unique column, so identical tokens would collide.
  return jwt.sign(
    { sub: user.id, role: user.tier, type: "refresh" },
    REFRESH_SECRET,
    { expiresIn: refreshSeconds, jwtid: crypto.randomUUID() },
  );
}

export function verifyAccessToken(token: string): TokenPayload {
  return jwt.verify(token, ACCESS_SECRET) as TokenPayload;
}

export function verifyRefreshToken(token: string): TokenPayload {
  return jwt.verify(token, REFRESH_SECRET) as TokenPayload;
}
