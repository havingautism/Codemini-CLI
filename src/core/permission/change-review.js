import { parsePatchText } from '../patch-parser.js';
import { redactReviewText } from './privacy.js';

const MAX_CHANGE_CHARS = 6000;

function checked(value) {
  if (typeof value !== 'string' || value.includes('\0') || value.includes('\uFFFD')) {
    throw new Error('Missing or binary change');
  }
  // If redaction hides a change, do not approve it on incomplete evidence.
  if (redactReviewText(value) !== value) throw new Error('Sensitive change');
  return value;
}

// Keep only the changed span, including whole lines for useful context.
// Do not send the rest of an observed file to an auxiliary provider.
function replacement(before, after) {
  checked(before);
  checked(after);
  const a = before.split('\n'), b = after.split('\n');
  let start = 0, end = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  while (end < Math.min(a.length, b.length) - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
  return { startLine: start + 1, removedLines: a.length - start - end, addedLines: b.length - start - end,
    before: a.slice(start, a.length - end).join('\n'), after: b.slice(start, b.length - end).join('\n') };
}

export function describeFileChange(name, args, observed) {
  if (name === 'apply_patch') {
    const patch = args.patch_text ?? args.input;
    if (typeof patch !== 'string' || patch.length > 100000) throw new Error('Unbounded patch');
    return parsePatchText(patch).map(({ type, path, movePath, chunks, content }) => ({
      type, path: checked(path), ...(movePath && { moveTo: checked(movePath) }),
      ...(chunks && { hunks: chunks.map(({ oldText, newText, context, eof }) => ({
        before: checked(oldText), after: checked(newText), ...(context && { context: checked(context) }), ...(eof && { eof })
      })) }),
      ...(content !== undefined && { after: checked(content) }),
    }));
  }
  const path = checked(args.path || args.file_path || args.file || args.ast_target?.path);
  if (!path.trim() || (args.ast_target && name === 'edit' && !args.old_string && !args.old_text)) {
    throw new Error('Unresolved edit target');
  }
  if (name === 'write' || name === 'create' || args.kind === 'rewrite_file') {
    const content = checked(name === 'edit' ? args.new_content : args.content);
    if (observed?.before != null) return { type: 'replace_file', path, ...replacement(observed.before, content) };
    return { type: name === 'create' || observed?.missing ? 'create' : 'create_or_replace_file', path, after: content };
  }
  if (name !== 'edit') throw new Error('Unknown mutation');
  const before = args.old_text ?? args.old_string;
  const after = args.new_text ?? args.new_string;
  if (args.kind === 'insert_before' || args.kind === 'insert_after') {
    return { type: args.kind, path, anchor: checked(args.anchor_text), after: checked(args.content) };
  }
  if (args.kind && args.kind !== 'replace_text') throw new Error('Unsupported edit');
  if (!before || args.edit || args.target || args.new_content != null || args.content != null) throw new Error('Ambiguous edit');
  return { type: 'replace_text', path, all: Boolean(args.replace_all), before: checked(before), after: checked(after),
    ...(args.start_line != null && { startLine: Number(args.start_line) }),
    ...(args.end_line != null && { endLine: Number(args.end_line) }) };
}

export function checkedFileChange(name, args, observed) {
  const change = describeFileChange(name, args, observed);
  if (JSON.stringify(change).length > MAX_CHANGE_CHARS) throw new Error('Change too large');
  return change;
}
