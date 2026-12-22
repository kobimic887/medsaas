/** One or two letters for an avatar: "maria.jansen" → "MJ", "alice@lab.com" → "A". */
export function initialsOf(name) {
  const words = String(name || "").split("@")[0].match(/[\p{L}\p{N}]+/gu) || [];
  const first = [...(words[0] || "")][0] || "";
  const last = words.length > 1 ? [...words[words.length - 1]][0] : "";
  return (first + last).toUpperCase();
}
