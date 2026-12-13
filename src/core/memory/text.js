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

// Explicit searches support single-character prefixes. For automatic recall,
// a particle such as 会 must not bring in every fact about 会员. Use adjacent
// pairs across segment boundaries too (ICU can split 超时 into two words).
const TURN_STOPWORDS = new Set(('a an and are as at be by can could do does for from how i if in is it me my of on or our '
  + 'please should so that the this to was we what when where which who why will with would you your '
  + '怎么 如何 什么 哪个 哪里 多少 请问 帮我 是否 可以 这个 那个 我们 需要 一下 为什么').split(' '));
const WEAK_TERMS = new Set('大小 周期 时间 位置 方式 命令 文件 目录 信息 内容 类型 名称 要求 规范 默认'.split(' '));

function turnTerms(text) {
  const terms = new Set(words(text).filter((word) => word.length > 1 && !TURN_STOPWORDS.has(word)));
  // Avoid creating pairs across grammatical particles or punctuation.
  for (const gram of cjkBigrams(text.replace(/[的了是在有什么吗呢和我要会用哪]/g, ' '))) {
    if (gram.length === 2 && !TURN_STOPWORDS.has(gram)) terms.add(gram);
  }
  const specific = [...terms].filter((term) => !WEAK_TERMS.has(term));
  return specific.length ? specific : terms;
}

/** Query-side: OR of quoted tokens; CJK words become bigrams, single CJK chars prefix-match. */
export function toFtsQuery(value, { turn = false } = {}) {
  const text = normalizeMemoryText(value).toLowerCase();
  if (!text) return '';
  const tokens = new Set();
  for (const word of turn ? turnTerms(text) : words(text)) {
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
