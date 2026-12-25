import sharp from "sharp";

// Detect letterboxing on the actual delivered canvas before making the landscape crop.
export async function frame(bytes: Buffer) {
  const original = await sharp(bytes).metadata();
  if (original.width < 700 || original.height < 394) throw Error("bad frame");
  bytes = await sharp(bytes)
    .removeAlpha()
    .resize(1536, 864, { fit: "cover", position: "center" })
    .png()
    .toBuffer();
  const {
    data,
    info: { width, height },
  } = await sharp(bytes)
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let top = 0,
    bottom = height;
  function empty(y: number) {
    let pixels = 0;
    for (let x = 0; x < width; x++) if (data[y * width + x] > 25) pixels++;
    return pixels < width * 0.025;
  }
  while (top < height / 2 && empty(top)) top++;
  while (bottom > height / 2 && empty(bottom - 1)) bottom--;
  // Do not keep the dark resampling fringe along the edge of a letterbox.
  top += 3;
  bottom -= 3;
  if (bottom - top < height * 0.14) throw Error("bad frame");
  return sharp(bytes)
    .extract({ left: 0, top, width, height: bottom - top })
    .resize(1344, 756, { fit: "cover", position: "center" })
    .jpeg({ quality: 91 })
    .toBuffer();
}
