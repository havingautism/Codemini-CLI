function baseKey(path) {
  return "codemini.reviewBase." + path.replaceAll("\\", "/");
}
export function rememberGitBase(path, name) {
  try { localStorage.setItem(baseKey(path), name); } catch { /* Optional preference. */ }
}
export function savedGitBase(path) {
  try { return localStorage.getItem(baseKey(path)); } catch { return ""; }
}

export function preferredBase(data, saved) {
  const { branches = [], current, defaultBase } = data;
  return [saved, defaultBase, "main", "master", "develop", "beta", ...branches]
    .find(name => name && name !== current && branches.includes(name)) || "";
}

export function filePatch(data, path, group) {
  const file = data?.files?.find(item => item.path === path && (!group || item.group === group));
  if (!file || !data.patch) return "";
  if (Number.isInteger(file.start)) return data.patch.slice(file.start, file.end);
  return data.patch.split(/(?=^diff --git )/m).filter(block =>
    block.match(/^diff --git a\/(.+) b\/(.+)$/m)?.slice(1).includes(path)).join("");
}
