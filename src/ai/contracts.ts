export type Task = "embedding" | "chat" | "agent" | "summary" | "memory";
export type Message = { role: "system" | "user" | "assistant" | "tool"; content: string; callId?: string; calls?: Call[] };
export type Call = { name: string; arguments: unknown; id: string; signature?: string };
export type Usage = { input: number; output: number };
export type Request = {
  messages: Message[];
  tools?: unknown[];
  texts?: string[];
  embeddingTask?: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT";
  json?: boolean;
  temperature: number;
  maxTokens: number;
};
export type Response = {
  content?: string;
  calls?: Call[];
  embeddings?: { index: number; vector: number[] }[];
  usage: Usage;
};
export interface Provider {
  name: string;
  // Only interchangeable embedding deployments may share a profile.
  profile?: string;
  inputPerMillion: number;
  outputPerMillion: number;
  upperBound(request: Request): Usage;
  execute(request: Request, signal: AbortSignal): Promise<Response>;
}
export type Routes = Partial<Record<Task, readonly Provider[]>>;
export type Scope = {
  userId: string;
  correlationId: string;
  signal?: AbortSignal;
  meter?: { cost: number; tokens: number; ceiling: number };
};
