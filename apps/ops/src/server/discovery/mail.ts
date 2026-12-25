import { z } from "zod";
import { child, endpoint, requestJson, SourceError } from "./http";
import type { Delivery, DiscoveryStore, MailPayload } from "./persistence";

const rule = z.strictObject({ email: z.strictObject({ email: z.email().max(254) }) });
const group = z.object({
  success: z.literal(true),
  result: z.object({
    id: z.string(),
    include: z.array(rule).min(1).max(200),
    require: z.array(z.never()).optional(),
    exclude: z.array(z.never()).optional(),
  }),
});
const receipt = z.object({ id: z.string().min(1).max(200) });
const deliveryEvent = z.object({ last_event: z.string().max(100) });
const identity = /^[A-Za-z0-9_-]{1,128}$/u;

export function mailEnabled(): boolean {
  return process.env.OPS_DISCOVERY_MAIL_ENABLED === "1";
}

async function allowlist(signal: AbortSignal): Promise<string[]> {
  const pinned = process.env.OPS_DISCOVERY_SINGLE_RECIPIENT;
  if (pinned !== undefined) {
    if (!z.email().max(254).safeParse(pinned).success) throw new SourceError(0);
    return [pinned];
  }
  const account = process.env.OPS_DISCOVERY_ACCESS_ACCOUNT_ID?.trim();
  const id = process.env.OPS_DISCOVERY_ACCESS_GROUP_ID?.trim();
  const token = process.env.OPS_DISCOVERY_ACCESS_API_TOKEN?.trim();
  if (!process.env.CF_ACCESS_TEAM_DOMAIN?.trim() || !process.env.CF_ACCESS_AUD?.trim() ||
    !account || !identity.test(account) || !id || !identity.test(id) || !token) throw new SourceError(0);
  const address = child(endpoint("OPS_DISCOVERY_ACCESS_API_URL", "https://api.cloudflare.com/client/v4"),
    `/accounts/${account}/access/groups/${id}`);
  const result = group.parse(await requestJson(address,
    { headers: { authorization: `Bearer ${token}` } }, 256 * 1024, signal));
  if (result.result.id !== id) throw new SourceError(0);
  return [...new Set(result.result.include.map(({ email }) => email.email.toLowerCase()))].sort();
}

function compose(from: string, origin: URL, delivery: Delivery): MailPayload {
  const { recipient, tasks, taskCount, kind } = delivery;
  const subject = kind === "initial" ? "Folio · 追更对账汇总" : kind === "hot" ? "Folio · 热门新作待办" : "Folio · 新集待办";
  const lines = tasks.map((task) => {
    const target = new URL("/", origin);
    target.searchParams.set("task", task.id);
    const name = task.episode ? `${task.title} 第 ${task.episode} 集` : task.title;
    const title = task.status === "review" ? `${name}（待核实）` : name;
    return `${title.replace(/[\r\n]+/gu, " ")}\n${target.href}`;
  });
  const remaining = taskCount > lines.length ? `\n\n另有 ${taskCount - lines.length} 条待办，打开运营工作台查看。` : "";
  return { from, to: [recipient], subject, text: `共 ${taskCount} 条待办。\n\n${lines.join("\n\n")}${remaining}` };
}

export async function sendMail(db: DiscoveryStore, now: string, signal: AbortSignal): Promise<void> {
  if (!mailEnabled() || !await db.mailReady(now)) return;
  let recipients: string[];
  try {
    recipients = await allowlist(signal);
  } catch {
    await db.mailWarning(now, "无法读取有效的 Cloudflare Access 显式邮箱组，邮件已暂停");
    return;
  }
  let resend: URL;
  let origin: URL;
  const from = process.env.OPS_DISCOVERY_MAIL_FROM?.trim() ?? "";
  const key = process.env.OPS_DISCOVERY_RESEND_API_KEY?.trim();
  try {
    if (!key || !/^[^\r\n<>]+@[a-z0-9.-]+$|^[^\r\n<>]+ <[^\r\n<>]+@[a-z0-9.-]+>$/iu.test(from) || from.length > 300) {
      throw new SourceError(0);
    }
    resend = endpoint("OPS_DISCOVERY_RESEND_URL", "https://api.resend.com/emails");
    origin = endpoint("OPS_DISCOVERY_ORIGIN");
  } catch {
    await db.mailWarning(now, "发信身份或工作台地址未配置，邮件已暂停");
    return;
  }
  await db.mailWarning(now);
  const deliveries = await db.deliveries(now, recipients, 12);
  const headers = { authorization: `Bearer ${key}` };
  await Promise.all(deliveries.map(async (delivery) => {
    const finish = (status: string, reason?: string, provider?: string) =>
      db.finishDelivery(delivery.id, delivery.lease, now, status, reason, provider);
    if (signal.aborted) return;
    if (delivery.providerId) {
      try {
        const event = deliveryEvent.parse(await requestJson(child(resend, `/${encodeURIComponent(delivery.providerId)}`),
          { headers }, 128 * 1024, signal));
        if (["bounced", "complained", "failed", "suppressed"].includes(event.last_event)) {
          await finish("bounced", "邮件服务商返回退信或投诉");
          return;
        }
      } catch {
        // Resend acceptance remains recorded even if receipt lookup is temporarily unavailable.
      }
      await finish("sent");
      return;
    }
    if (!delivery.tasks.length) {
      await finish("canceled");
      return;
    }
    if (process.env.OPS_DISCOVERY_SINGLE_RECIPIENT && (delivery.recipient !== process.env.OPS_DISCOVERY_SINGLE_RECIPIENT ||
        delivery.payload && (delivery.payload.to.length !== 1 || delivery.payload.to[0] !== delivery.recipient))) {
      await finish("canceled");
      return;
    }
    if (delivery.firstAttemptAt && Date.parse(now) - Date.parse(delivery.firstAttemptAt) >= 23 * 3_600_000 + 50 * 60_000) {
      await finish("unknown", "提交结果未知，需核对服务商回执");
      return;
    }
    const payload = delivery.payload ?? compose(from, origin, delivery);
    try {
      await db.beginDelivery(delivery.id, delivery.lease, now, payload);
      const result = receipt.parse(await requestJson(resend, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "Idempotency-Key": `folio-discovery/${delivery.id}`,
        },
        body: JSON.stringify(payload),
      }, 128 * 1024, signal));
      // An explicit null is serialized only by the bridge for a missing optional reason.
      await finish("sent", undefined, result.id);
    } catch (error) {
      const status = error instanceof SourceError ? error.status : 0;
      if (status >= 400 && status < 500 && ![408, 409, 429].includes(status)) {
        await finish("failed", "邮件服务商拒绝提交");
      } else {
        await finish("queued", "邮件提交未获确认");
      }
    }
  }));
}
