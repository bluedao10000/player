import { z } from "zod";
import type { OpsStore } from "../../contracts/ops-types";
import { argsByOperation, discoveryRpc } from "../discovery/persistence";
import { localDiscovery } from "./discovery";
import { databaseBridgeBodyLimit, databaseBridgeUrl } from "./bridge";
import { errorResponse, readJson } from "./http";
import { localStore } from "./local-store";
import { withDatabase } from "./postgres";
import { parseOps } from "./validation";

const record = z.record(z.string(), z.unknown());
const storeArgs = {
  list: z.union([z.tuple([]), z.tuple([record])]),
  get: z.tuple([z.string()]),
  saveDraft: z.tuple([record]),
  update: z.tuple([z.array(record)]),
  remove: z.tuple([z.string(), z.number().int().min(1)]),
  metrics: z.union([z.tuple([z.array(record)]), z.tuple([z.array(record), z.boolean()])]),
  acquireSession: z.tuple([z.string(), z.boolean()]),
  finishSession: z.union([
    z.tuple([z.string(), z.string()]),
    z.tuple([z.string(), z.string(), z.string()]),
  ]),
} satisfies Record<keyof OpsStore, z.ZodType>;

const argsByMethod = { ...storeArgs, discovery: z.tuple([discoveryRpc]) };
const rpcRequest = z.strictObject({
  method: z.enum(Object.keys(argsByMethod) as (keyof typeof argsByMethod)[]), args: z.array(z.unknown()),
});

async function runOperation(connectionString: string, method: keyof typeof argsByMethod, args: unknown[]) {
  if (method === "discovery") {
    const [{ operation, args: discoveryArgs }] = parseOps(argsByMethod.discovery, args);
    const execute = localDiscovery[operation] as (...params: unknown[]) => Promise<unknown>;
    const validated = parseOps(argsByOperation[operation] as z.ZodType<unknown[]>, discoveryArgs);
    return withDatabase(connectionString, () => execute(...validated));
  }
  const execute = localStore[method] as (...params: unknown[]) => Promise<unknown>;
  const validated = parseOps(storeArgs[method] as z.ZodType<unknown[]>, args);
  return withDatabase(connectionString, () => execute(...validated));
}

export async function handleDatabase(request: Request, connectionString: string): Promise<Response> {
  if (request.url !== databaseBridgeUrl || request.method !== "POST") {
    return new Response(null, { status: 404 });
  }
  try {
    const { method, args } = parseOps(rpcRequest, await readJson(request, databaseBridgeBodyLimit));
    const result = await runOperation(connectionString, method, args);
    return Response.json({ result: result ?? null }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("cache-control", "no-store");
    return response;
  }
}
