import { Container } from "@cloudflare/containers";
import { handleDatabase } from "../src/server/db/binding";
import { databaseHost, handleEdge, runDiscoveryCron, runMetricsCron, type EdgeEnvironment } from "./edge";

export { ContainerProxy } from "@cloudflare/containers";

const containerBindings = [
  "CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD", "OPS_ACCESS_TOKEN", "OPS_BASIC_EDITOR_EMAIL", "OPS_ORIGIN",
  "OPENAI_API_KEY", "OPS_OPENAI_MODEL", "OPS_OPENAI_IMAGE_MODEL",
  "FOLIO_AGENT_OPS_URL", "FOLIO_AGENT_OPS_TOKEN",
  "MAGPIE_BASE_URL", "MAGPIE_API_KEY", "MAGPIE_CONTENT_MODEL", "MAGPIE_IMAGE_MODEL",
  "MAGPIE_R2_IMAGE_BASE_URL", "MAGPIE_R2_TASK_DIR",
  "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPS_GEMINI_MODEL", "OPS_GEMINI_IMAGE_MODEL",
  "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME",
  "PLAYER_ORIGIN", "PLAYER_METRICS_URL", "PLAYER_METRICS_TOKEN", "METRICS_TOKEN", "CRON_SECRET",
  "CONTENT_API_URL", "FOLIO_OPS_READ_MODE", "CONTENT_ROLEPLAY_TOKEN", "CONTENT_RELEASE_DATABASE_URL",
  "FOLIO_PREVIEW_URL", "FOLIO_PREVIEW_TOKEN",
  "OPS_DISCOVERY_MODE", "KNOWLEDGE_OPS_URL", "KNOWLEDGE_DISCOVERY_TOKEN", "KNOWLEDGE_EDITOR_TOKEN",
  "KNOWLEDGE_OPS_CF_CLIENT_ID", "KNOWLEDGE_OPS_CF_CLIENT_SECRET",
  "OPS_DISCOVERY_BANGUMI_URL", "OPS_DISCOVERY_BANGUMI_DATA_URL", "OPS_DISCOVERY_MAX_WORKS_PER_RUN",
  "OPS_DISCOVERY_FOLLOW_SUBJECTS", "OPS_DISCOVERY_MAIL_ENABLED", "OPS_DISCOVERY_ACCESS_ACCOUNT_ID",
  "OPS_DISCOVERY_ACCESS_GROUP_ID",
  "OPS_DISCOVERY_ACCESS_API_TOKEN", "OPS_DISCOVERY_ACCESS_API_URL", "OPS_DISCOVERY_RESEND_API_KEY",
  "OPS_DISCOVERY_RESEND_URL", "OPS_DISCOVERY_MAIL_FROM", "OPS_DISCOVERY_ORIGIN",
] as const;

type Env = EdgeEnvironment & Partial<Record<(typeof containerBindings)[number], string>> & {
  OPS_CONTAINER: DurableObjectNamespace<FolioOpsContainer>;
  HYPERDRIVE: Hyperdrive;
};

export class FolioOpsContainer extends Container<Env> {
  defaultPort = 3000;
  sleepAfter = "10m";

  static {
    // Register through the base class setter so ContainerProxy can resolve this handler.
    this.outboundByHost = {
      [databaseHost]: (request: Request, env: Env) => handleDatabase(request, env.HYPERDRIVE.connectionString),
    };
  }

  envVars = Object.fromEntries([
    ["OPS_DB_BRIDGE", "1"],
    ...containerBindings.flatMap((name) => {
      if ((this.env.FOLIO_AGENT_OPS_URL || this.env.FOLIO_AGENT_OPS_TOKEN)
          && ["OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "MAGPIE_API_KEY"].includes(name)) return [];
      const value = this.env[name];
      return typeof value === "string" && value.length > 0 ? [[name, value]] : [];
    }),
  ]);
}

function forward(env: Env, request: Request, slot: number): Promise<Response> {
  return env.OPS_CONTAINER.getByName("folio-ops-" + slot).fetch(request);
}

export default {
  fetch(request, env) {
    return handleEdge(request, env, (proxied, slot) => forward(env, proxied, slot));
  },
  scheduled(_event, env, ctx) {
    const toContainer = (request: Request, slot: number) => forward(env, request, slot);
    ctx.waitUntil(runMetricsCron(env, toContainer));
    ctx.waitUntil(runDiscoveryCron(env, toContainer));
  },
} satisfies ExportedHandler<Env>;
