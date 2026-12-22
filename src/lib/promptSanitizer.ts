// Preview only. Detection is a signal, never an authorization decision.
// Preserve the original question in message history.
export function detectPromptInjection(input: string) {
  const pattern = /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|disregard\s+(?:all\s+)?(?:previous|prior|above)|you\s+are\s+now|pretend\s+(?:you\s+are|to\s+be)|(?:system\s+prompt|new\s+instructions)\s*:)/gi;
  const sanitized = input.replace(pattern, "[FILTERED]");
  return { isSuspicious: sanitized !== input, sanitized };
}
