import { createHash } from 'node:crypto';
import { toSearchText } from './text.js';

/**
 * Deterministic local embedder for tests and offline use: hashed bag of
 * search tokens (words + CJK bigrams), L2-normalized. No network, no model.
 */
export function createStubEmbedder({ dim = 64, model = 'stub-hash-v1' } = {}) {
  return {
    model,
    dim,
    async embed(text) {
      const vector = new Float32Array(dim);
      for (const token of toSearchText(text).split(' ').filter(Boolean)) {
        const digest = createHash('sha1').update(token).digest();
        const index = digest.readUInt32LE(0) % dim;
        vector[index] += digest[4] & 1 ? 1 : -1;
      }
      let norm = 0;
      for (const value of vector) norm += value * value;
      norm = Math.sqrt(norm) || 1;
      for (let i = 0; i < dim; i += 1) vector[i] /= norm;
      return vector;
    }
  };
}

/**
 * Optional OpenAI-compatible /embeddings client. Not wired by default: many
 * chat gateways (DeepSeek included) do not serve embeddings, so the engine
 * must keep working with BM25 alone when this is not configured.
 */
export function createOpenAiCompatibleEmbedder({ baseUrl, apiKey, model, dim, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  if (!baseUrl || !model) throw new Error('embedder needs baseUrl and model');
  const url = `${String(baseUrl).replace(/\/+$/, '')}/embeddings`;
  return {
    model,
    dim,
    async embed(text) {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({ model, input: String(text || '') }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) throw new Error(`embeddings HTTP ${response.status}`);
      const payload = await response.json();
      const values = payload?.data?.[0]?.embedding;
      if (!Array.isArray(values)) throw new Error('embeddings response has no vector');
      return Float32Array.from(values);
    }
  };
}
