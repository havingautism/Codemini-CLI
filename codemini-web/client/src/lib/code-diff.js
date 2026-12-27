import { diffLines } from "diff";
import { isUnifiedPatch } from "./file-change-preview.js";

function rows(text) {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
}

export function compareText(before, after) {
  // Keep the review responsive on wholesale rewrites.
  const parts = diffLines(before, after, { maxEditLength: 1000, timeout: 60 }) ?? [
    { removed: true, value: before }, { added: true, value: after },
  ];
  return parts.flatMap(part => rows(part.value).map(text => ({
    kind: part.added ? "added" : part.removed ? "removed" : "context",
    text,
  })));
}

// Hunk positions are the source of line numbers. Metadata is only
// stripped outside a hunk: "+++x" can be a real addition.
export function patchLines(patch, path) {
  const rawLines = rows(patch);
  const multiple = rawLines.filter(raw => raw.startsWith("diff --git ")).length > 1;
  const result = [];
  let oldLine, newLine, inHunk = false;
  for (const raw of rawLines) {
    if (raw.startsWith("diff --git ")) {
      inHunk = false;
      if (multiple || !path) {
        const name = raw.match(/ b\/(.+)$/)?.[1] || raw.slice(11);
        result.push({ kind: "context", text: name });
      }
      continue;
    }
    if (raw.startsWith("*** ")) {
      inHunk = /^\*\*\* (Add|Update|Delete) File: /.test(raw);
      oldLine = newLine = undefined;
      if (!/^\*\*\* (Begin|End) Patch$/.test(raw)) result.push({ kind: "context", text: raw });
      continue;
    }
    if (raw.startsWith("@@")) {
      const match = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      oldLine = match ? Number(match[1]) : undefined;
      newLine = match ? Number(match[2]) : undefined;
      inHunk = true;
      if (result.at(-1)?.number != null) result.push({ kind: "context", text: "⋯" });
      if (!match && raw.slice(2).trim()) result.push({ kind: "context", text: raw.slice(2).trim() });
      continue;
    }
    if (inHunk && /^[+ -]/.test(raw)) {
      const kind = raw[0] === "+" ? "added" : raw[0] === "-" ? "removed" : "context";
      const number = kind === "removed" ? oldLine : newLine;
      result.push({ kind, text: raw.slice(1), ...(number != null && { number }) });
      if (kind !== "added" && oldLine != null) oldLine++;
      if (kind !== "removed" && newLine != null) newLine++;
      continue;
    }
    if (!inHunk && /^(?:index |--- |\+\+\+ |(?:new|deleted) file mode )/.test(raw)) continue;
    result.push({ kind: "context", text: raw });
  }
  return result.length ? result : rawLines.map(text => ({ kind: "context", text }));
}

export function previewLines({ preview, action, before, after, path }) {
  if (preview) {
    if (isUnifiedPatch(preview) || /^\*\*\* (Begin Patch|.* File:)/m.test(preview)) {
      return patchLines(preview, path);
    }
    return rows(preview).map(raw => {
      const signed = raw.match(/^([+-]?)(\d*)\| ?(.*)$/);
      if (!signed) return { kind: "context", text: raw };
      const removed = signed[1] === "-" || (!signed[1] && action === "delete");
      return { kind: removed ? "removed" : "added", text: signed[3], ...(signed[2] && { number: Number(signed[2]) }) };
    });
  }
  if (typeof before === "string" && typeof after === "string") return compareText(before, after);
  if (typeof after === "string") {
    return rows(after).map((text, i) => ({ kind: action === "create" ? "added" : "context", text, number: i + 1 }));
  }
  return [];
}
