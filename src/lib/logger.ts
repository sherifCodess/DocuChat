import { requestContext } from "./requestContext";
import winston from "winston";
import { config } from "./config";
import { scrubSensitiveData } from "./scrub";

const isProduction = config.NODE_ENV === "production";

// Applies the scrubber to every string in a log entry, including nested objects.
const sensitive = /^(?:authorization|cookie|set-cookie|.*password(?:hash)?|.*username|.*secret|.*token|.*api[_-]?key|email|deviceInfo|rawBody|content|payload|database_url)$/i;

function scrubDeep(value: any, depth = 0): any {
  if (typeof value === "string") return scrubSensitiveData(value);
  if (depth >= 6) return "[REDACTED]";
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (value instanceof Error) return { name: value.name, message: scrubSensitiveData(value.message) };
  if (value instanceof Date) return value.toISOString();
  if (proto !== Object.prototype && proto !== null) return "[REDACTED]";
  const out: Record<string, any> = {};
  for (const [key, v] of Object.entries(value)) out[key] = sensitive.test(key) ? "[REDACTED]" : scrubDeep(v, depth + 1);
  return out;
}

// Redaction: secrets never reach the logs, whatever code logged them.
const redact = winston.format((info) => {
  if (requestContext.getStore()) info.correlationId ??= requestContext.getStore();
  for (const key of Object.keys(info)) {
    if (key === "level") continue;
    (info as any)[key] = sensitive.test(key) ? "[REDACTED]" : scrubDeep((info as any)[key]);
  }
  return info;
});

export const logger = winston.createLogger({
  level: isProduction ? "http" : "debug",
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    redact(),
    isProduction
      ? winston.format.json()
      : winston.format.combine(
          winston.format.colorize(),
          winston.format.printf(({ timestamp, level, message, ...meta }) => {
            const metaStr = Object.keys(meta).length
              ? ` ${JSON.stringify(meta)}`
              : "";
            return `${timestamp} ${level}: ${message}${metaStr}`;
          }),
        ),
  ),
  defaultMeta: { service: "docuchat" },
  transports: [new winston.transports.Console()],
});
