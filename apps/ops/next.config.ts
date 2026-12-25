import type { NextConfig } from "next";
const piRuntime = [
  // Pi resolves these modules and assets at runtime, outside the static import graph.
  "./node_modules/@earendil-works/pi-ai/dist/auth/oauth/**/*.js",
  "./node_modules/@earendil-works/pi-ai/dist/api/{google-generative-ai,openai-responses}.js",
  "./node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/*.json",
  "./node_modules/quickjs-wasi/quickjs.wasm",
];

const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  output: "standalone",
  // Ops owns its package lock, Pi runtime and Node dependencies.
  outputFileTracingRoot: process.cwd(),
  compress: false,
  serverExternalPackages: ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "playwright-core", "@sparticuz/chromium", "sharp", "pg", "typebox"],
  outputFileTracingIncludes: {
    "/api/chat": piRuntime,
    "/api/discovery": piRuntime,
    "/api/internal/discovery/run": piRuntime,
  },
  outputFileTracingExcludes: {
    // The standalone server uses system Chromium. The bundled browser remains available to the local demo.
    "**": ["./node_modules/@sparticuz/chromium/**/*", "./node_modules/modern-tar/**/*"],
  },
  experimental: { cpus: 2 },
};
export default config;
