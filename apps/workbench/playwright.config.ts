import { defineConfig, devices } from "@playwright/test";

const port = 5198;
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./test",
  outputDir: "./test-results",
  fullyParallel: true,
  use: { baseURL: url, locale: "zh-CN", viewport: { width: 1440, height: 900 } },
  projects: [
    { name: "chromium-light", use: { ...devices["Desktop Chrome"], colorScheme: "light" } },
    { name: "chromium-dark", use: { ...devices["Desktop Chrome"], colorScheme: "dark" } },
  ],
  webServer: {
    command: `npm run dev -- --port ${port}`,
    url,
    env: { VITE_API_MODE: "mock", KNOWLEDGE_ADMIN_TOKEN: "" },
  },
});
