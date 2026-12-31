// Only ordinary UTF-8 text edits can be applied independently. Keep renames,
// mode transitions, binary patches and single-hunk files as whole-file actions.
export function gitHunks(file, patch) {
  if (file?.status !== 'M' || !file.group || !patch || patch.includes('\uFFFD')) return [];
  const [header, ...hunks] = patch.split(/(?=^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/m);
  if (hunks.length < 2 || /^(?:old mode|new mode|rename |copy )/m.test(header)) return [];
  return hunks.map(body => ({ header, body }));
}
