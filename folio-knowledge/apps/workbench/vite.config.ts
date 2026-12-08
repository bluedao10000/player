import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const appDir = fileURLToPath(new URL(".", import.meta.url));
const repoDir = fileURLToPath(new URL("../..", import.meta.url));
const apiPaths = "^/api/v1/(briefing|decisions|works|stats|trends|runs|artifacts|evidence|plans|agent/runs)(?:[/?]|$)";

export default defineConfig(({ command, mode }) => {
  const env = command === "serve"
    ? loadEnv(mode, repoDir, ["KNOWLEDGE_ADMIN_TOKEN", "KNOWLEDGE_API_PORT", "WORKBENCH_API_TARGET"])
    : {};
  const target = env.WORKBENCH_API_TARGET ?? `http://127.0.0.1:${env.KNOWLEDGE_API_PORT || 4323}`;

  return {
    plugins: [react()],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    server: {
      host: "127.0.0.1",
      port: 5199,
      strictPort: true,
      cors: false,
      fs: { allow: [appDir, fileURLToPath(new URL("../../node_modules", import.meta.url))] },
      proxy: {
        [apiPaths]: {
          target,
          // The local proxy has operator authority. Reject requests from other browser origins.
          bypass({ headers }) {
            const { origin, host, "sec-fetch-site": site } = headers;
            if ((origin && origin !== `http://${host}`) || (site && site !== "same-origin" && site !== "none")) {
              return false;
            }
          },
          changeOrigin: true,
          configure(proxy) {
            proxy.on("proxyReq", (request) => {
              if (env.KNOWLEDGE_ADMIN_TOKEN) {
                request.setHeader("Authorization", `Bearer ${env.KNOWLEDGE_ADMIN_TOKEN}`);
              }
            });
          },
        },
      },
    },
  };
});
