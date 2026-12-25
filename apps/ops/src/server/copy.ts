export function isSingleLineCopy(value: string) {
  return !/[\r\n\u2028\u2029\0]|https?:\/\/|\?explore=/iu.test(value);
}

// Keep tags in the exported copy, but count only the prose toward sentence and character limits.
export function copyProse(value: string): string | undefined {
  if (!isSingleLineCopy(value)) return;
  const start = value.indexOf("#");
  const prose = (start < 0 ? value : value.slice(0, start)).trim();
  if (!prose || [...prose].length > 90) return;
  if (start >= 0) {
    const tags = value.slice(start).split(/\s+/u);
    if (tags.length > 5 || tags.some(tag => !/^#[\p{L}\p{N}\p{M}_-]{1,20}$/u.test(tag))) return;
  }
  return prose;
}
