import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import desktopConfig from "../desktop/electron-builder.config.cjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const seen = new Set();
const missing = [];
const queue = [...Object.values(pkg.bin), pkg.main, "desktop/preload.cjs", "codemini-web/server.js"]
  .map((entry) => path.resolve(root, entry));
const re =
  /from\s+['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)|require\(\s*['"](\.[^'"]+)['"]\s*\)/g;

while (queue.length) {
  const file = queue.shift();
  if (seen.has(file)) continue;
  seen.add(file);
  if (!fs.existsSync(file)) {
    missing.push(file);
    continue;
  }
  if (!file.endsWith(".js") && !file.endsWith(".mjs") && !file.endsWith(".cjs")) continue;
  const text = fs.readFileSync(file, "utf8");
  let match;
  const copy = new RegExp(re);
  while ((match = copy.exec(text))) {
    const spec = match[1] || match[2] || match[3];
    if (!spec) continue;
    let resolved = path.resolve(path.dirname(file), spec);
    if (!path.extname(resolved)) {
      if (fs.existsSync(`${resolved}.js`)) resolved = `${resolved}.js`;
      else if (fs.existsSync(path.join(resolved, "index.js"))) {
        resolved = path.join(resolved, "index.js");
      }
    }
    if (!seen.has(resolved)) queue.push(resolved);
  }
}

function isPublished(file, prefixes) {
  return prefixes.some((prefix) => {
    const r = path.relative(prefix, file);
    return r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
  });
}

function unpackagedFiles(files) {
  const prefixes = files.map((item) => path.resolve(root, item.replace(/\/\*\*\/\*$/, "")));
  return [...seen]
    .filter((file) => {
      const rel = path.relative(root, file);
      return !rel.startsWith("..") && !path.isAbsolute(rel)
        && fs.existsSync(file) && !isPublished(file, prefixes);
    })
    .map((file) => path.relative(root, file))
    .sort();
}

const npmUnpackaged = unpackagedFiles([...pkg.files, "package.json"]);
const desktopUnpackaged = unpackagedFiles(desktopConfig.files);

if (missing.length || npmUnpackaged.length || desktopUnpackaged.length) {
  console.error("missing:", missing.map((f) => path.relative(root, f)));
  console.error("unpackaged for npm:", npmUnpackaged);
  console.error("unpackaged for desktop:", desktopUnpackaged);
  process.exit(1);
}

console.log(`ok reachable=${seen.size} all packaged`);
