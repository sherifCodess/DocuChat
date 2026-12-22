import { config } from "./lib/config"; // must stay first: loads and validates .env
import express from "express";
import { live } from "./ai/routes";
import { AppError } from "./lib/errors";
import { sanitizeInput } from "./middleware/sanitize";
import { metricsMiddleware } from "./middleware/metricsMiddleware";
import health from "./routes/health";
import metrics from "./routes/metrics";
import cors from "cors";
import helmet from "helmet";
import { requestLogger } from "./middleware/requestLogger";
import "./events/auth.events"; // registers the event listeners (Day 3)
import "./events/admin.events";
import "./events/document.events";
import "./events/security.events";
import { attachFingerprint } from "./middleware/fingerprint";
import "./queues/document.worker"; // starts the document processing worker (Day 3)
import { bullBoardAdapter } from "./config/bull-board";
import { authenticate } from "./middleware/auth";
import { requirePermission } from "./middleware/authorize";
import authRoutes from "./routes/auth";
import reviewRoutes from "./routes/reviews";
import protocol from "./mcp/server";
import memoryRoutes from "./routes/memory";
import agentRoutes from "./routes/agent";
import documentRoutes from "./routes/documents";
import conversationRoutes from "./routes/conversation";
import adminRoutes from "./routes/admin";
import webhookRoutes from "./routes/webhooks";
import swaggerUi from "swagger-ui-express";
import { swaggerSpec } from "./config/swagger";
import { errorHandler } from "./middleware/errorHandler";

const app = express();

// === MIDDLEWARE (runs on every request) ===
app.use(requestLogger);
app.use(metricsMiddleware);
const apiHeaders = helmet({
  contentSecurityPolicy: { useDefaults: false, directives: {
    defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"],
    formAction: ["'none'"], connectSrc: ["'self'"],
  } },
});
const uiHeaders = helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'"],
  styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", "data:"],
  upgradeInsecureRequests: config.NODE_ENV === "production" ? [] : null,
} } });
app.use((req, res, next) => {
  const ui = /^\/(api-docs|admin\/queues)(?:\/|$)/.test(req.path);
  return (ui ? uiHeaders : apiHeaders)(req, res, next);
});
const frontend = config.FRONTEND_URL ?? "http://localhost:5173";
const backend = config.BACKEND_URL ?? (config.NODE_ENV === "production" ? undefined : `http://localhost:${config.PORT}`);
app.use((req, res, next) => {
  const origin = req.get("Origin");
  if (origin && origin !== frontend && origin !== backend && !req.path.startsWith("/webhooks/")) {
    return res.status(403).json({ success: false, error: {
      code: "ORIGIN_DENIED", message: "Origin not allowed",
    } });
  }
  next();
});
app.use(cors({
  origin: backend ? [frontend, backend] : [frontend], credentials: true, maxAge: 86400,
  methods: ["GET", "POST", "PATCH", "DELETE"],
  allowedHeaders: ["Authorization", "Content-Type", "X-Correlation-Id", "If-None-Match", "Idempotency-Key", "X-DocuChat-Demo"],
  exposedHeaders: ["ETag", "X-Correlation-Id", "RateLimit-Limit", "RateLimit-Remaining",
    "RateLimit-Reset", "Retry-After"],
}));
// Webhook routes need the RAW request body to verify signatures (Day 4).
// It must be captured BEFORE express.json() parses and discards the original bytes.
app.use(
  "/webhooks",
  express.raw({
    type: "application/json",
    verify: (req: any, _res: any, buf: Buffer) => {
      req.rawBody = buf;
    },
  }),
);

app.use(express.json());
app.use(sanitizeInput);
app.use(attachFingerprint);
app.use(health);
app.use(metrics);

// === API DOCS (Day 4) ===
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// Also serve the raw JSON spec (useful for code generators)
app.get("/api-docs.json", (req, res) => {
  res.json(swaggerSpec);
});

// === API v1 ===
app.use(["/api/v1/agent","/api/v1/conversations","/mcp"],(req,_res,next)=>{
  if(live && req.method==="POST" && req.get("X-DocuChat-Demo")!=="synthetic")
    return next(new AppError("Confirm synthetic demo data only",403,"DEMO_CONSENT_REQUIRED"));
  next();
});
app.use("/api/v1/auth", authRoutes);
app.use("/mcp",protocol);
app.use("/api/v1/reviews",reviewRoutes);
app.use("/api/v1/memory",memoryRoutes);
app.use("/api/v1/agent", agentRoutes);
app.use("/api/v1/documents", documentRoutes);
app.use("/api/v1/conversations", conversationRoutes);
app.use("/api/v1/admin", adminRoutes);

// Webhooks (Day 4): signed by the provider, no login. The raw body was captured above.
app.use("/webhooks", webhookRoutes);

// Queue dashboard (Day 3): open in development, protected in production, as the doc advises
if (config.NODE_ENV !== "test") {
  app.use("/admin/queues", authenticate, requirePermission("roles:manage"), bullBoardAdapter.getRouter());
} else {
  app.use("/admin/queues", bullBoardAdapter.getRouter());
}

// When v2 exists:
// app.use('/api/v2/documents', documentRoutesV2);

// 404 handler for unknown routes
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: { code: "NOT_FOUND", message: `Route ${req.path} not found` },
  });
});

// Global error handler (MUST be last)
app.use(errorHandler);
export default app;
