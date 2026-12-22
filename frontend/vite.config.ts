import { defineConfig } from "vitest/config";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react(), tailwind()],
  server: { strictPort: true },
  preview: { strictPort: true },
  build: { manifest: true },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.unit.ts?(x)"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      reporter: ["text", "html", "json-summary"],
    },
  },
});
