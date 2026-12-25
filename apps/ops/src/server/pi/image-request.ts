export const directImageModel = "codex/gpt-image-2";

export function imageRequest(
  model: string,
  prompt: string,
  images: Uint8Array[],
  gateway: boolean,
) {
  const fields = {
    model,
    prompt,
    size: "1536x2048",
    output_format: "png",
    quality: "high",
    ...(gateway && { n: 1, response_format: "b64_json" }),
  };
  if (!images.length)
    return { path: "generations", body: JSON.stringify(fields) };
  const form = new FormData();
  for (const [field, value] of Object.entries(fields))
    form.set(field, String(value));
  for (const image of images) {
    form.append(
      gateway && images.length === 1 ? "image" : "image[]",
      new Blob([Uint8Array.from(image)], { type: "image/png" }),
      "reference.png",
    );
  }
  return { path: "edits", body: form };
}
