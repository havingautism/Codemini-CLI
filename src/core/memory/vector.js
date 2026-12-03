import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export function encodeVector(values) {
  const array = values instanceof Float32Array ? values : Float32Array.from(values);
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

export function decodeVector(blob) {
  const bytes = blob instanceof Uint8Array ? blob : new Uint8Array(blob);
  const copy = bytes.slice();
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}

function jsCosineDistance(left, right) {
  if (left == null || right == null) return null;
  const a = decodeVector(left);
  const b = decodeVector(right);
  if (a.length !== b.length || a.length === 0) return null;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 1;
  return 1 - dot / Math.sqrt(na * nb);
}

/**
 * Exposes mem_cosine_distance(a, b) to SQL. Prefers sqlite-vec's native
 * vec_distance_cosine when the optional package loads (linux x64/arm64,
 * darwin x64/arm64, win x64); otherwise a JS UDF with the same contract
 * (loongarch/mips, win arm64, packaged apps without the extension).
 * Either way the distance is computed inside the same SQL statement that
 * applies authorization, so filtering happens before Top-K.
 */
export function installVectorFunctions(db, { mode = 'auto', extensionPath = '' } = {}) {
  db.function('mem_cosine_distance', { deterministic: true }, jsCosineDistance);
  if (mode === 'js') return { backend: 'js', distanceSql: 'mem_cosine_distance' };
  try {
    // Packaged Electron apps pass an asar-unpacked path explicitly.
    db.loadExtension(extensionPath || require('sqlite-vec').getLoadablePath());
    db.prepare('SELECT vec_version() AS v').get();
    return { backend: 'sqlite-vec', distanceSql: 'vec_distance_cosine' };
  } catch (error) {
    if (mode === 'sqlite-vec') throw error;
    return { backend: 'js', distanceSql: 'mem_cosine_distance', reason: String(error?.message || error) };
  }
}
