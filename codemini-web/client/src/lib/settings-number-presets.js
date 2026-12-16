const tokenOptions = (...sizesInK) => sizesInK.map((k) => ({
  label: k === 1024 ? "1M" : `${k}K`,
  value: k * 1024,
}));

export const CONTEXT_TOKEN_PRESETS = tokenOptions(32, 128, 256, 512, 1024);
export const OUTPUT_TOKEN_PRESETS = tokenOptions(4, 8, 16, 32, 128);
export const AGENT_STEP_PRESETS = [100, 250, 500, 1000].map((value) => ({ label: String(value), value }));
