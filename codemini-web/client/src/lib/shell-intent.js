import { isShellToolName } from "./tool-names.js";

export function shellIntent(card) {
  const name = String(card?.name || "").trim().split("(", 1)[0].trim();
  if (!isShellToolName(name)) return null;
  let args = card?.arguments;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return null; // Older records and partial streaming updates fall back to the usual label.
    }
  }
  if (typeof args?.description !== "string") return null;
  const clean = args.description
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return null;
  const points = Array.from(clean);
  const description = points.length > 72 ? points.slice(0, 71).join("").trimEnd() + "…" : clean;
  return { name, description };
}
