import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { getBaseConfigDir } from './paths.js';
import { saveAttachmentMetadata, loadAttachmentMetadata } from './web-metadata-sqlite-store.js';
import { DOCUMENT_EXTENSIONS } from '../../codemini-web/shared/document-formats.js';

// One attachment path for the Web composer (paste / upload), `codemini feishu
// run` and `codemini run`: same type checks, size limits, text extraction,
// image encoding and model-text block, so a pasted image and an image passed
// with --image reach the model byte-for-byte the same way.
export const MAX_ATTACHMENTS = 8;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_TEXT_CHARS = 80_000;
export const MODEL_IMAGE_MAX_DIMENSION = 1568;
export const MODEL_IMAGE_WEBP_QUALITY = 80;
export const IMAGE_ATTACHMENT_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
export const DOCUMENT_ATTACHMENT_EXTENSIONS = new Set(DOCUMENT_EXTENSIONS);
export const SUPPORTED_ATTACHMENT_EXTENSIONS = new Set([
  ...IMAGE_ATTACHMENT_EXTENSIONS,
  ...DOCUMENT_ATTACHMENT_EXTENSIONS,
]);
const IMAGE_MIME_BY_FORMAT = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const WEB_IMAGE_NOTE = 'Image file uploaded by the Web UI. Use the path if local inspection is needed.';

export class AttachmentError extends Error {}

export function getAttachmentUploadDir() {
  return path.join(getBaseConfigDir(), 'web-ui-uploads');
}

export function safeUploadFileName(name = '') {
  const ext = path.extname(String(name || '')).toLowerCase();
  const base = path
    .basename(String(name || 'attachment'), ext)
    .replace(/[^A-Za-z0-9._\-\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${base || 'attachment'}${ext}`;
}

export function attachmentSessionDir(sessionId = '') {
  const safeSession = String(sessionId || 'unknown').replace(/[^A-Za-z0-9._-]+/g, '-');
  return path.join(getAttachmentUploadDir(), safeSession || 'unknown');
}

export function attachmentMetaPath(sessionId, id) {
  return path.join(attachmentSessionDir(sessionId), `${String(id || '').replace(/[^A-Za-z0-9._-]+/g, '')}.json`);
}

export function attachmentPublicUrl(sessionId, id) {
  return `/api/attachments/${encodeURIComponent(String(sessionId || ''))}/${encodeURIComponent(String(id || ''))}/file`;
}

export function clipAttachmentText(text = '') {
  const value = String(text || '').replace(/\r\n/g, '\n').trim();
  if (value.length <= MAX_ATTACHMENT_TEXT_CHARS) return { text: value, truncated: false };
  return {
    text: `${value.slice(0, MAX_ATTACHMENT_TEXT_CHARS).trimEnd()}\n\n[Attachment text truncated at ${MAX_ATTACHMENT_TEXT_CHARS} characters.]`,
    truncated: true,
  };
}

export async function extractAttachmentText(buffer, ext) {
  if (!DOCUMENT_ATTACHMENT_EXTENSIONS.has(ext)) return '';
  // Loaded on demand: the document parser is heavy and most callers never need it.
  const { extractDocumentText } = await import('../../codemini-web/lib/document-text.js');
  return extractDocumentText(buffer);
}

/** Plain UTF-8 text: valid UTF-8 and no NUL bytes. */
export function decodeTextAttachment(buffer) {
  if (buffer.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

/** Real image type from the bytes (sharp), never from the file name. */
export async function detectImageMime(buffer) {
  try {
    const metadata = await sharp(buffer, { animated: false }).metadata();
    return IMAGE_MIME_BY_FORMAT[metadata.format] || '';
  } catch {
    return '';
  }
}

/**
 * Validates one file and decides how the model sees it. `allowText` adds
 * UTF-8 text and code files (inlined like extracted document text); the Web
 * upload keeps its original image + document set.
 */
/** Name and size checks that need no bytes (Web checks these before reading the upload). */
export function preflightAttachment({ name, size, allowText = false }) {
  const originalName = safeUploadFileName(name || 'attachment');
  const ext = path.extname(originalName).toLowerCase();
  if (!SUPPORTED_ATTACHMENT_EXTENSIONS.has(ext) && !allowText) {
    throw new AttachmentError('Unsupported attachment type. Use images, PDF, Word, PowerPoint, or Excel.');
  }
  if (Number(size || 0) > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentError('Attachment is too large. Maximum size is 20 MB.');
  }
  return { originalName, ext };
}

export async function inspectAttachment({ name, buffer, size, type = '', allowText = false }) {
  const byteSize = Number(size ?? buffer?.length ?? 0);
  const { originalName, ext } = preflightAttachment({ name, size: byteSize, allowText });
  const image = IMAGE_ATTACHMENT_EXTENSIONS.has(ext);
  const document = DOCUMENT_ATTACHMENT_EXTENSIONS.has(ext);
  if (image) {
    const mime = await detectImageMime(buffer);
    if (!mime) throw new AttachmentError('Invalid image attachment. Use a valid PNG, JPEG, WebP, or GIF image.');
    return { originalName, ext, kind: 'image', mime, size: byteSize, text: '' };
  }
  if (document) {
    return { originalName, ext, kind: 'document', mime: type || '', size: byteSize, text: await extractAttachmentText(buffer, ext) };
  }
  const text = decodeTextAttachment(buffer);
  if (text == null) {
    throw new AttachmentError('Unsupported attachment type. Use images, PDF, Word, PowerPoint, Excel, or a UTF-8 text file.');
  }
  return { originalName, ext, kind: 'text', mime: type || 'text/plain', size: byteSize, text };
}

/**
 * Validates and stores one attachment. With `copy` (Web uploads, Feishu runs
 * whose caller deletes its temp file) the bytes go to the session's upload
 * dir; otherwise the meta points at `sourcePath` in place.
 */
export async function saveAttachment({ name, buffer, size, type = '', sessionId, allowText = false, copy = true, sourcePath = '', inspected: known = null }) {
  const inspected = known || await inspectAttachment({ name, buffer, size, type, allowText });
  const id = randomUUID();
  let storedPath = sourcePath ? path.resolve(sourcePath) : '';
  if (copy || !storedPath) {
    const sessionDir = attachmentSessionDir(sessionId);
    await fs.mkdir(sessionDir, { recursive: true });
    storedPath = path.join(sessionDir, `${id}-${inspected.originalName}`);
    await fs.writeFile(storedPath, buffer);
  }
  const clipped = clipAttachmentText(inspected.text);
  const meta = {
    id,
    name: inspected.originalName,
    mime: inspected.mime,
    extension: inspected.ext,
    kind: inspected.kind,
    size: buffer.length,
    path: storedPath,
    text: clipped.text,
    textChars: clipped.text.length,
    truncated: clipped.truncated,
    uploadedAt: new Date().toISOString(),
  };
  saveAttachmentMetadata(sessionId, meta);
  return meta;
}

export function publicAttachment(sessionId, meta) {
  return {
    id: meta.id,
    name: meta.name,
    mime: meta.mime,
    kind: meta.kind,
    size: meta.size,
    path: meta.path,
    url: attachmentPublicUrl(sessionId, meta.id),
    textChars: meta.textChars,
    truncated: meta.truncated,
    preview: meta.text ? meta.text.slice(0, 500) : '',
  };
}

export async function loadAttachmentMetas(sessionId, ids = []) {
  if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS) {
    throw new Error(`Attachment IDs must be an array with at most ${MAX_ATTACHMENTS} items.`);
  }
  const cleanIds = [...new Set(ids.map((id) => String(id || '').trim()).filter(Boolean))];
  const metas = [];
  for (const id of cleanIds) {
    const metaFile = attachmentMetaPath(sessionId, id);
    try {
      let parsed = loadAttachmentMetadata(sessionId, id);
      if (!parsed) {
        parsed = JSON.parse(await fs.readFile(metaFile, 'utf8'));
        if (parsed?.id === id && parsed?.path) saveAttachmentMetadata(sessionId, parsed);
      }
      if (parsed?.id !== id || !parsed?.path) throw new Error('Invalid attachment metadata');
      await fs.access(parsed.path);
      metas.push(parsed);
    } catch {
      throw new Error('Attachment not found in this session. Please upload it again.');
    }
  }
  return metas;
}

export function buildAttachmentModelText(line, metas = [], { imageNote = WEB_IMAGE_NOTE } = {}) {
  const prompt = String(line || '').trim();
  if (!metas.length) return '';
  const blocks = metas.map((meta, index) => {
    const header = [
      `Attachment ${index + 1}: ${meta.name || meta.id}`,
      `Type: ${meta.kind || 'file'}${meta.mime ? ` (${meta.mime})` : ''}`,
      `Path: ${meta.path || ''}`,
      `Size: ${meta.size || 0} bytes`,
    ];
    if (meta.kind === 'image') {
      return [...header, `Content: ${imageNote}`].join('\n');
    }
    return [
      ...header,
      meta.truncated ? 'Note: Extracted text was truncated for context size.' : '',
      '',
      meta.kind === 'text' ? 'Text:' : 'Extracted text:',
      meta.text || '[No extractable text found.]',
    ].filter(Boolean).join('\n');
  });
  return [prompt, '', '<uploaded_attachments>', blocks.join('\n\n---\n\n'), '</uploaded_attachments>'].join('\n');
}

/** Downscaled WebP for the model (same size and quality as Web uploads). */
export async function encodeModelImage(meta) {
  try {
    const data = await sharp(meta.path, { animated: false })
      .rotate()
      .resize({ width: MODEL_IMAGE_MAX_DIMENSION, height: MODEL_IMAGE_MAX_DIMENSION, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: MODEL_IMAGE_WEBP_QUALITY, effort: 4 })
      .toBuffer();
    return { mime: 'image/webp', data: data.toString('base64'), filename: meta.path, name: meta.name };
  } catch {
    const data = await fs.readFile(meta.path);
    return { mime: meta.mime || 'image/jpeg', data: data.toString('base64'), filename: meta.path, name: meta.name };
  }
}

/**
 * Turns stored attachment metas into what submitMessage takes: the UI list,
 * `modelText` with the <uploaded_attachments> block and `modelImages`.
 * `vision: false` keeps images as path-only references.
 */
export async function buildAttachmentSubmission(sessionId, line, metas = [], { vision = true, imageNote } = {}) {
  const note = vision ? imageNote : NON_VISION_IMAGE_NOTE;
  const modelText = buildAttachmentModelText(line, metas, note ? { imageNote: note } : {});
  const modelImages = vision
    ? await Promise.all(metas.filter((meta) => meta.kind === 'image').map(encodeModelImage))
    : [];
  return {
    attachments: metas.map((meta) => ({
      id: meta.id,
      name: meta.name,
      mime: meta.mime,
      kind: meta.kind,
      size: meta.size,
      url: attachmentPublicUrl(sessionId, meta.id),
    })),
    ...(modelImages.length ? { modelImages } : {}),
    ...(modelText ? { modelText } : {}),
  };
}

export const NON_VISION_IMAGE_NOTE = 'Image file. The current model cannot view images, so only this path was passed; say so if the image matters.';

export async function resolveAttachmentSubmission(sessionId, line, attachmentIds = []) {
  const metas = await loadAttachmentMetas(sessionId, attachmentIds);
  return buildAttachmentSubmission(sessionId, line, metas);
}

/**
 * CLI side: reads `--image` / `--file` paths (relative to cwd) and validates
 * them before any session work, so a bad path fails fast with exit 1.
 * `kind: 'image'` additionally requires an image.
 */
export async function readAttachmentArgs(entries = [], { cwd = process.cwd() } = {}) {
  if (entries.length > MAX_ATTACHMENTS) {
    throw new AttachmentError(`Too many attachments: ${entries.length}. Maximum ${MAX_ATTACHMENTS} per run.`);
  }
  const files = [];
  for (const { kind, value } of entries) {
    const raw = String(value || '').trim();
    const flag = kind === 'image' ? '--image' : '--file';
    if (!raw) throw new AttachmentError(`${flag} needs a file path.`);
    if (/^data:/i.test(raw)) {
      throw new AttachmentError(`${flag} takes a file path, not a data URL. Save the content to a temp file and pass its path.`);
    }
    const sourcePath = path.resolve(cwd, raw);
    let stat;
    try { stat = await fs.stat(sourcePath); } catch {
      throw new AttachmentError(`${flag} ${raw}: file not found.`);
    }
    if (!stat.isFile()) throw new AttachmentError(`${flag} ${raw}: not a regular file.`);
    if (stat.size > MAX_ATTACHMENT_BYTES) throw new AttachmentError(`${flag} ${raw}: Attachment is too large. Maximum size is 20 MB.`);
    const buffer = await fs.readFile(sourcePath);
    const name = path.basename(sourcePath);
    let inspected;
    try {
      inspected = await inspectAttachment({ name, buffer, size: buffer.length, allowText: true });
    } catch (error) {
      throw new AttachmentError(`${flag} ${raw}: ${error.message}`);
    }
    if (kind === 'image' && inspected.kind !== 'image') {
      throw new AttachmentError(`--image ${raw}: not an image. Use PNG, JPEG, WebP, or GIF, or pass it with --file.`);
    }
    files.push({ name, buffer, sourcePath, kind: inspected.kind, inspected });
  }
  return files;
}

/** Stores files from readAttachmentArgs and returns the submitMessage fields. */
export async function attachFilesToSubmission(sessionId, line, files = [], { vision = true, copy = true, store = true } = {}) {
  if (!files.length) return { attachments: [] };
  const metas = [];
  for (const file of files) {
    if (!store) {
      // No session to file it under (`codemini run`): reference in place.
      const clipped = clipAttachmentText(file.inspected.text);
      metas.push({
        id: randomUUID(), name: file.inspected.originalName, mime: file.inspected.mime,
        extension: file.inspected.ext, kind: file.inspected.kind, size: file.buffer.length,
        path: path.resolve(file.sourcePath), text: clipped.text, textChars: clipped.text.length,
        truncated: clipped.truncated,
      });
      continue;
    }
    metas.push(await saveAttachment({
      name: file.name, buffer: file.buffer, size: file.buffer.length,
      sessionId, allowText: true, copy, sourcePath: file.sourcePath, inspected: file.inspected,
    }));
  }
  return buildAttachmentSubmission(sessionId, line, metas, {
    vision,
    imageNote: 'Image file attached by the caller. Use the path if local inspection is needed.',
  });
}

/**
 * `read` on an image: the same checks and encoding as an upload. Returns the
 * tool result; `model_images` is lifted off by the agent loop and sent as
 * image input after the tool results (see provider lowering).
 */
export async function readImageForModel(target, { displayPath, size, vision = true, model = '' } = {}) {
  if (Number(size || 0) > MAX_ATTACHMENT_BYTES) {
    throw new Error(`cannot read "${displayPath}": image is larger than 20 MB`);
  }
  const buffer = await fs.readFile(target);
  const mime = await detectImageMime(buffer);
  if (!mime) throw new Error(`cannot read "${displayPath}": not a valid PNG, JPEG, WebP, or GIF image`);
  let width = 0;
  let height = 0;
  try { ({ width = 0, height = 0 } = await sharp(buffer, { animated: false }).metadata()); } catch {}
  const facts = `${displayPath} (${mime}, ${width}x${height}, ${buffer.length} bytes)`;
  if (!vision) {
    return {
      path: displayPath, phase: 'image', mime, width, height, size_bytes: buffer.length,
      content: `Image not shown: the current model${model ? ` (${model})` : ''} cannot view images. File: ${facts}.`,
    };
  }
  const image = await encodeModelImage({ path: target, mime, name: path.basename(target) });
  return {
    path: displayPath, phase: 'image', mime, width, height, size_bytes: buffer.length,
    content: `Image attached after the tool results: ${facts}.`,
    model_images: [{ mime: image.mime, data: image.data }],
  };
}
