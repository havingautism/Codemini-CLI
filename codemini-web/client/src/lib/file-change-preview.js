export function isUnifiedPatch(text) {
  const value = String(text || "");
  return (
    value.startsWith("diff --git ") ||
    value.startsWith("@@ ") ||
    value.includes("\ndiff --git ") ||
    value.includes("\n@@ ")
  );
}

export function collectFileChangePatch(change) {
  if (Array.isArray(change?.changes) && change.changes.length) {
    const joined = change.changes
      .map((item) => String(item?.diffPreview || "").trim())
      .filter(Boolean)
      .join("\n");
    if (joined) return joined;
  }
  return String(change?.diffPreview || "").trim();
}

export function resolveFileChangeSequenceAction(actions = []) {
  const sequence = actions
    .map((action) => String(action || "").trim())
    .filter(Boolean);
  if (!sequence.length) return "edit";

  const existedBefore = sequence[0] !== "create";
  const existsAfter = sequence[sequence.length - 1] !== "delete";
  if (!existedBefore && !existsAfter) return null;
  if (!existedBefore) return "create";
  return existsAfter ? "edit" : "delete";
}

export function canShowFileChangeUndo(change) {
  const ids = Array.isArray(change?.changeSetIds)
    ? change.changeSetIds
    : change?.changeSetId
      ? [change.changeSetId]
      : [];
  if (!ids.filter(Boolean).length) return false;
  if (change?.revertedAt) return false;
  return true;
}

export function buildFileChangePreviewLines(previewText, action = "edit") {
  return String(previewText || "")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const signedMatch = line.match(/^([+-])(\d+)?\|\s?(.*)$/);
      if (signedMatch) {
        const number = signedMatch[2] || "";
        const type = signedMatch[1] === "-" ? "remove" : "add";
        return {
          marker: signedMatch[1],
          number,
          oldNumber: type === "remove" ? number : "",
          newNumber: type === "add" ? number : "",
          text: signedMatch[3] || "",
          type,
        };
      }
      const match = line.match(/^(\d+)\|\s?(.*)$/);
      const number = match ? match[1] : "";
      const type = action === "delete" ? "remove" : "add";
      return {
        marker: type === "remove" ? "-" : "+",
        number,
        oldNumber: type === "remove" ? number : "",
        newNumber: type === "add" ? number : "",
        text: match ? match[2] : line,
        type,
      };
    });
}

/** +/- and context lines from unified git patches (oplog). */
export function unifiedPatchToPreviewLines(patch) {
  const lines = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of String(patch || "").split(/\r?\n/)) {
    if (raw.startsWith("@@")) {
      const match = raw.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
        inHunk = true;
      }
      continue;
    }
    if (raw.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) {
      lines.push({
        type: "add",
        marker: "+",
        number: String(newLine),
        oldNumber: "",
        newNumber: String(newLine),
        text: raw.slice(1),
      });
      newLine += 1;
      continue;
    }
    if (raw.startsWith("-")) {
      lines.push({
        type: "remove",
        marker: "-",
        number: String(oldLine),
        oldNumber: String(oldLine),
        newNumber: "",
        text: raw.slice(1),
      });
      oldLine += 1;
      continue;
    }
    if (raw.startsWith(" ")) {
      lines.push({
        type: "context",
        marker: " ",
        number: String(newLine || oldLine),
        oldNumber: String(oldLine),
        newNumber: String(newLine),
        text: raw.startsWith(" ") ? raw.slice(1) : raw,
      });
      oldLine += 1;
      newLine += 1;
    }
  }
  return lines;
}

export function resolveFileChangePreviewLines(patch, action = "edit") {
  const text = String(patch || "").trim();
  if (!text) return [];
  if (isUnifiedPatch(text)) return unifiedPatchToPreviewLines(text);
  return buildFileChangePreviewLines(text, action);
}

export const FILE_CHANGE_OVERVIEW_LIMIT = 5;
const LARGE_FILE_CHANGE_DIFF_CHARS = 500_000;

export function fileChangePage(changes, requestedPage = 1) {
  const list = Array.isArray(changes) ? changes : [];
  const pageCount = Math.max(1, Math.ceil(list.length / FILE_CHANGE_OVERVIEW_LIMIT));
  const page = Math.min(pageCount, Math.max(1, requestedPage));
  const start = (page - 1) * FILE_CHANGE_OVERVIEW_LIMIT;
  return { page, pageCount, files: list.slice(start, start + FILE_CHANGE_OVERVIEW_LIMIT) };
}

export function splitFileChangePath(pathText) {
  const normalized = String(pathText || "").replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return { directory: "", filename: normalized || "file" };
  const filename = normalized.slice(slash + 1);
  return {
    directory: normalized.slice(0, slash + 1),
    filename: filename || normalized,
  };
}

export function fileTreeNodes(files) {
  const folders = new Map();
  for (const file of files) {
    const { directory } = splitFileChangePath(file.path);
    if (!folders.has(directory)) folders.set(directory, []);
    folders.get(directory).push(file);
  }
  return Array.from(folders, ([directory, entries]) => {
    const grouped = Boolean(directory) && entries.length > 1;
    return [
      ...(grouped ? [{ kind: "folder", path: directory, name: directory.slice(0, -1) || directory }] : []),
      ...entries.map(file => ({
        kind: "file", path: file.path, parent: grouped ? directory : null,
        depth: grouped ? 1 : 0, file,
      })),
    ];
  }).flat();
}

export function fileChangeCountLabel(change) {
  const action = String(change?.action || "edit");
  if (action === "create") return { kind: "created" };
  if (action === "delete") return { kind: "deleted" };
  return {
    kind: "counts",
    added: Number(change?.linesAdded || 0),
    removed: Number(change?.linesRemoved || 0),
  };
}

function gitDiffPath(pathText) {
  return String(pathText || "file").replace(/\\/g, "/").replace(/\r?\n/g, "") || "file";
}

function parseSignedPreviewLine(line, action) {
  const signed = line.match(/^([+-])(\d+)?\|\s?(.*)$/);
  if (signed) {
    return {
      type: signed[1] === "-" ? "remove" : "add",
      number: signed[2] ? Number(signed[2]) : 1,
      text: signed[3] ?? "",
    };
  }
  const plain = line.match(/^(\d+)\|\s?(.*)$/);
  if (plain) {
    return {
      type: action === "delete" ? "remove" : "add",
      number: Number(plain[1]),
      text: plain[2] ?? "",
    };
  }
  if (!line) return null;
  return {
    type: action === "delete" ? "remove" : "add",
    number: 1,
    text: line,
  };
}

function formatSignedHunk(removes, adds) {
  const oldCount = removes.length;
  const newCount = adds.length;
  const oldStart = oldCount ? removes[0].number ?? 1 : adds[0]?.number ?? 0;
  const newStart = newCount ? adds[0].number ?? 1 : removes[0]?.number ?? 0;
  const body = [
    ...removes.map((line) => `-${line.text}`),
    ...adds.map((line) => `+${line.text}`),
  ];
  return [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...body].join("\n");
}

function signedPreviewToUnifiedPatch(text, { path, action }) {
  const hunks = [];
  let removes = [];
  let adds = [];
  const flush = () => {
    if (!removes.length && !adds.length) return;
    hunks.push(formatSignedHunk(removes, adds));
    removes = [];
    adds = [];
  };
  for (const line of String(text || "").split("\n")) {
    if (!line.trim() || line.startsWith("#")) {
      flush();
      continue;
    }
    const parsed = parseSignedPreviewLine(line, action);
    if (!parsed) continue;
    if (parsed.type === "remove") {
      if (adds.length) flush();
      removes.push(parsed);
      continue;
    }
    adds.push(parsed);
  }
  flush();
  if (!hunks.length) return "";
  const file = gitDiffPath(path);
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, ...hunks].join("\n");
}

function unifiedPatchIsPartial(patch) {
  const text = String(patch || "");
  const header = text.split(/^@@ /m)[0] || text;
  const canBeComplete =
    header.startsWith("diff --git ") ||
    /^--- [^\n]*\t\r?\n\+\+\+ [^\n]*\t(?:\r?\n|$)/m.test(header);
  if (!canBeComplete) return true;
  const hunks = [...text.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)];
  if (hunks.length !== 1) return true;
  const oldStart = Number(hunks[0][1]);
  const oldCount = hunks[0][2] === undefined ? 1 : Number(hunks[0][2]);
  const newStart = Number(hunks[0][3]);
  const newCount = hunks[0][4] === undefined ? 1 : Number(hunks[0][4]);
  if (oldStart + (oldCount ? 0 : 1) > 1) return true;
  if (newStart + (newCount ? 0 : 1) > 1) return true;
  return false;
}

function signedPreviewFromOldNew(meta) {
  const oldText = meta?.oldText;
  const newText = meta?.newText;
  if (!oldText && !newText) return "";
  const start = Number(meta?.changedLine) || 1;
  const lines = [];
  if (oldText) {
    String(oldText).split(/\r?\n/).forEach((line, index) => {
      lines.push(`-${start + index}| ${line}`);
    });
  }
  if (newText) {
    String(newText).split(/\r?\n/).forEach((line, index) => {
      lines.push(`+${start + index}| ${line}`);
    });
  }
  return lines.join("\n");
}

export function toolMetaToFileChangeDiff(meta) {
  const preview = String(meta?.diffPreview || "").trim();
  const text = preview || signedPreviewFromOldNew(meta);
  return prepareFileChangeDiff(text, {
    path: meta?.path,
    action: meta?.action,
  });
}

export function prepareFileChangeDiff(text, { path = "file", action = "edit" } = {}) {
  const raw = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!raw) return { patch: "", partial: true };
  if (isUnifiedPatch(raw)) return { patch: raw, partial: unifiedPatchIsPartial(raw) };
  return {
    patch: signedPreviewToUnifiedPatch(raw, { path, action }),
    partial: true,
  };
}

export function fileChangeDiffOptions(themeType, { partial = true, patchLength = 0 } = {}) {
  const large = patchLength > LARGE_FILE_CHANGE_DIFF_CHARS;
  return {
    theme: { dark: "pierre-dark", light: "pierre-light" },
    themeType,
    disableLineNumbers: false,
    overflow: "wrap",
    diffStyle: "unified",
    diffIndicators: "bars",
    lineHoverHighlight: "both",
    disableBackground: false,
    expansionLineCount: 20,
    hunkSeparators: partial ? "simple" : "line-info-basic",
    lineDiffType: large ? "none" : "word-line",
    maxLineDiffLength: large ? 0 : 1000,
    tokenizeMaxLineLength: large ? 1 : 1000,
    disableFileHeader: true,
  };
}
