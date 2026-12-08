import { createHash } from 'node:crypto';
import { normalizeMemoryText } from '../memory-policy.js';

const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const CJK_RUN = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
let segmenter = null;
function getSegmenter() {
  if (segmenter !== null) return segmenter;
  try {
    segmenter = typeof Intl?.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : false;
  } catch {
    segmenter = false;
  }
  return segmenter;
}

function words(text) {
  const seg = getSegmenter();
  if (!seg) return text.split(/\s+/).filter(Boolean);
  return Array.from(seg.segment(text), (part) => part.segment.trim())
    .filter((part) => part && /[\p{L}\p{N}]/u.test(part));
}

function cjkBigrams(text) {
  const out = [];
  for (const run of text.match(CJK_RUN) || []) {
    const chars = Array.from(run);
    if (chars.length === 1) out.push(chars[0]);
    for (let i = 0; i + 1 < chars.length; i += 1) out.push(chars[i] + chars[i + 1]);
  }
  return out;
}

/**
 * Index-side tokens: dictionary words (Intl.Segmenter, ICU) plus CJK
 * character bigrams. Bigrams make recall independent of how ICU happened to
 * segment a sentence; words keep BM25 precise. unicode61 then splits on spaces.
 */
export function toSearchText(value) {
  const text = normalizeMemoryText(value).toLowerCase();
  if (!text) return '';
  return [...words(text), ...cjkBigrams(text)].join(' ');
}

/**
 * Query-side only, so no reindex: the index has no stemmer, so "validated" never
 * matched "validation". A long plain-Latin word also prefix-matches its stem.
 */
function latinStem(word) {
  if (word.length < 6 || !/^[a-z]+$/.test(word)) return '';
  const stem = word.replace(/(ations?|ings?|ments?|ions?|ness|ers?|ed|es|ly|s|e)$/, '');
  return stem.length >= 4 && stem !== word ? stem : '';
}

/** Query-side: OR of quoted tokens; CJK words become bigrams, single CJK chars prefix-match. */
export function toFtsQuery(value) {
  const text = normalizeMemoryText(value).toLowerCase();
  if (!text) return '';
  const tokens = new Set();
  for (const word of words(text)) {
    if (CJK.test(word)) {
      const grams = cjkBigrams(word);
      for (const gram of grams) tokens.add(Array.from(gram).length === 1 ? `"${gram}"*` : `"${gram}"`);
    } else {
      tokens.add(`"${word.replace(/"/g, '""')}"`);
      const stem = latinStem(word);
      if (stem) tokens.add(`"${stem}"*`);
    }
  }
  return [...tokens].join(' OR ');
}

export function contentHash(value) {
  return createHash('sha256').update(normalizeMemoryText(value).toLowerCase()).digest('hex');
}
