import { normalizeFilePathValue } from './tool-args-helpers.js';

function normalizePatchText(value = "") {
  return String(value || "").replace(/\r\n|\r/g, "\n");
}

export function parsePatchText(rawPatchText = "") {
  const text = normalizePatchText(rawPatchText).trim();
  if (!text) throw new Error("patch_text is required");
  const lines = text.split("\n");
  if (lines[0] !== "*** Begin Patch") {
    throw new Error("patch must start with *** Begin Patch");
  }
  if (lines[lines.length - 1] !== "*** End Patch") {
    throw new Error("patch must end with *** End Patch");
  }
  const hunks = [];
  let i = 1;
  while (i < lines.length - 1) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (line.startsWith("*** Add File: ")) {
      const filePath = normalizeFilePathValue(line.slice("*** Add File: ".length), { stripInlineRange: true }).trim();
      i += 1;
      const contentLines = [];
      while (i < lines.length - 1 && !lines[i].startsWith("*** ")) {
        if (!lines[i].startsWith("+")) {
          throw new Error(`add file lines must start with + for ${filePath}`);
        }
        contentLines.push(lines[i].slice(1));
        i += 1;
      }
      hunks.push({ type: "add", path: filePath, content: contentLines.join("\n") });
      continue;
    }
    if (line.startsWith("*** Delete File: ")) {
      const filePath = normalizeFilePathValue(line.slice("*** Delete File: ".length), { stripInlineRange: true }).trim();
      hunks.push({ type: "delete", path: filePath });
      i += 1;
      continue;
    }
    if (line.startsWith("*** Update File: ")) {
      const filePath = normalizeFilePathValue(line.slice("*** Update File: ".length), { stripInlineRange: true }).trim();
      i += 1;
      let movePath = "";
      if (i < lines.length - 1 && lines[i].startsWith("*** Move to: ")) {
        movePath = normalizeFilePathValue(lines[i].slice("*** Move to: ".length), { stripInlineRange: true }).trim();
        i += 1;
      }
      const chunks = [];
      while (i < lines.length - 1 && !lines[i].startsWith("*** ")) {
        if (!lines[i].startsWith("@@")) {
          throw new Error(`update chunk for ${filePath} must start with @@`);
        }
        const context = lines[i].slice(2).trim();
        i += 1;
        const oldLines = [];
        const newLines = [];
        let eof = false;
        while (
          i < lines.length - 1 &&
          !lines[i].startsWith("@@") &&
          (!lines[i].startsWith("*** ") || lines[i] === "*** End of File")
        ) {
          const changeLine = lines[i];
          if (changeLine === "*** End of File") {
            eof = true;
            i += 1;
            break;
          }
          if (changeLine.startsWith(" ")) {
            oldLines.push(changeLine.slice(1));
            newLines.push(changeLine.slice(1));
          } else if (changeLine.startsWith("-")) {
            oldLines.push(changeLine.slice(1));
          } else if (changeLine.startsWith("+")) {
            newLines.push(changeLine.slice(1));
          } else if (!changeLine.trim()) {
            oldLines.push("");
            newLines.push("");
          } else {
            throw new Error(`invalid patch line in ${filePath}: ${changeLine.slice(0, 80)}`);
          }
          i += 1;
        }
        chunks.push({ context, eof, oldText: oldLines.join("\n"), newText: newLines.join("\n") });
      }
      hunks.push({ type: movePath ? "move" : "update", path: filePath, movePath, chunks });
      continue;
    }
    throw new Error(`unknown patch header: ${line}`);
  }
  if (hunks.length === 0) throw new Error("patch rejected: no file changes");
  return hunks;
}
