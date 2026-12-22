// Day 3 (security): scrub sensitive values from anything that may be logged or reported
export function scrubSensitiveData(data: any): any {
  if (typeof data !== "string") return data;

  const patterns = [
    /Bearer [A-Za-z0-9\-._~+\/]+=*/g, // JWT tokens
    /\b(?:postgres(?:ql)?|mysql|rediss?|mongodb(?:\+srv)?):\/\/[^\s]+/gi,
    /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,
    /sk-[A-Za-z0-9_-]{20,}/g, // OpenAI keys
    /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[^"'\s,}]+/gi,
    /password["']?\s*[:=]\s*["']?[^"'\s,}]+/gi, // password in any format
  ];

  let scrubbed = data;
  for (const pattern of patterns) {
    scrubbed = scrubbed.replace(pattern, "[REDACTED]");
  }
  return scrubbed;
}
