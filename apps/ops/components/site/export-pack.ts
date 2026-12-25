import type { Pack } from "@/src/contracts/ops-types";
import { imageAssets, mediaPath, safeLink } from "./ops-data";

const encoder = new TextEncoder();
const crcTable = Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function zipFiles(files: { name: string; bytes: Uint8Array<ArrayBuffer> }[]) {
  const entries: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directoryLength = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const size = file.bytes.length;
    const crc = crc32(file.bytes);
    const entry = new DataView(new ArrayBuffer(30));
    entry.setUint32(0, 0x04034b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 0x0800, true);
    entry.setUint16(12, 33, true);
    entry.setUint32(14, crc, true);
    entry.setUint32(18, size, true);
    entry.setUint32(22, size, true);
    entry.setUint16(26, name.length, true);
    entries.push(entry.buffer, name, file.bytes);

    const index = new DataView(new ArrayBuffer(46));
    index.setUint32(0, 0x02014b50, true);
    index.setUint16(4, 20, true);
    index.setUint16(6, 20, true);
    index.setUint16(8, 0x0800, true);
    index.setUint16(14, 33, true);
    index.setUint32(16, crc, true);
    index.setUint32(20, size, true);
    index.setUint32(24, size, true);
    index.setUint16(28, name.length, true);
    index.setUint32(42, offset, true);
    directory.push(index.buffer, name);
    offset += 30 + name.length + size;
    directoryLength += 46 + name.length;
  }
  const footer = new DataView(new ArrayBuffer(22));
  footer.setUint32(0, 0x06054b50, true);
  footer.setUint16(8, files.length, true);
  footer.setUint16(10, files.length, true);
  footer.setUint32(12, directoryLength, true);
  footer.setUint32(16, offset, true);
  return new Blob([...entries, ...directory, footer.buffer], { type: "application/zip" });
}

export async function exportPack(pack: Pack, signal: AbortSignal) {
  const [slide1, slide2] = imageAssets(pack).map((asset) => mediaPath(asset?.mediaUrl));
  if (!slide1 || !slide2) throw new Error("两张图片生成后即可导出");
  async function loadImage(url: string) {
    const response = await fetch(url, { signal });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/png")) throw new Error("图片下载失败，请重试");
    return new Uint8Array(await response.arrayBuffer());
  }
  const [meme, dialog] = await Promise.all([loadImage(slide1), loadImage(slide2)]);
  if (signal.aborted) return;
  const copy = pack.assets.find(({ slot }) => slot === "social_copy");
  const link = safeLink(pack.link.targetUrl);
  const file = zipFiles([
    { name: "01-引流梗图.png", bytes: meme },
    { name: "02-站内试聊.png", bytes: dialog },
    { name: "发布文案.txt", bytes: encoder.encode([copy?.copyTitle, copy?.copyBody, link].filter(Boolean).join("\n\n")) },
    ...(link ? [{ name: "试聊链接.txt", bytes: encoder.encode(link) }] : []),
  ]);
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${pack.title.replace(/[\\/:*?"<>|\p{Cc}]/gu, "-").slice(0, 80) || "Folio-图文包"}.zip`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
