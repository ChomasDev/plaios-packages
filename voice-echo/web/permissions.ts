/** "none" and not an empty text: an empty setting falls back to the default list, which gives access. */
export function toIdList(ids: readonly string[]): string {
  return ids.join(",") || "none";
}

export function toggleId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];
}
