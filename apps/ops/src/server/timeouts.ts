// Include slow image transfers, same-task delivery retries and the remaining draft work.
export function timeouts() {
  const gateway = process.env.OPS_DEMO !== "1" && Boolean(process.env.MAGPIE_BASE_URL?.trim() || process.env.FOLIO_AGENT_OPS_URL?.trim());
  const imageMs = (gateway ? 15 : 3) * 60_000;
  const turnMs = imageMs + 120_000;
  return { imageMs, turnMs, leaseMs: turnMs + 60_000 };
}
