import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

// Generate a static-host header file beside an already built SPA.
// Reject a missing or mismatched API instead of silently permitting any origin.
const api = process.env.VITE_API_ORIGIN;
if (!api || !api.startsWith("https://") || new URL(api).origin !== api)
  throw new Error("Set an exact HTTPS API origin before release");
const dir = resolve(process.argv[2] ?? "dist");
const manifest = JSON.parse(
  readFileSync(resolve(dir, ".vite/manifest.json"), "utf8"),
);
const entry = manifest["index.html"]?.file;
if (
  !/^assets\/[a-zA-Z0-9._-]+\.js$/.test(entry ?? "") ||
  !containsOrigin(readFileSync(resolve(dir, entry), "utf8"))
)
  throw new Error("API origin differs from the build");
function containsOrigin(bundle) {
  return ['"', "'", "`"].some((quote) => bundle.includes(quote + api + quote));
}
const headers = [
  "/*",
  "  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src " +
    api +
    "; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "  X-Content-Type-Options: nosniff",
  "  Referrer-Policy: no-referrer",
  "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
  "  Strict-Transport-Security: max-age=31536000",
  "/assets/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  "/",
  "  Cache-Control: no-cache",
  "/index.html",
  "  Cache-Control: no-cache",
  "/mark.svg",
  "  Cache-Control: no-cache",
  "",
];
writeFileSync(resolve(dir, "_headers"), headers.join("\n"), { flag: "wx" });
