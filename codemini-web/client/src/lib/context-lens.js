import { getContextUsage } from "./message-model-identity.js";

const colors = {
  history: "#5686ed", results: "#9775db", system: "#29ac96",
  memory: "#e5a348", schemas: "#dc7291",
};

// The provider reports the total only. Scale estimates to that total and
// round cumulative boundaries so integer rows always add up to the meter.
export function contextLens(runtime, compaction) {
  const meter = getContextUsage(runtime);
  if (!meter) return null;
  const pending = Number.isFinite(compaction?.contextPct);
  const pct = pending ? Math.max(0, Math.min(100, compaction.contextPct)) : meter.pct;
  const used = pending ? Math.round(meter.max * pct / 100) : meter.used;
  const weights = Object.entries(colors).map(([key, color]) => ({
    key, color, weight: runtime.contextParts?.[key],
  })).filter(row => Number.isFinite(row.weight) && row.weight > 0);
  const total = weights.reduce((sum, row) => sum + row.weight, 0);
  const split = Boolean(!pending && used && total);
  let cumulative = 0;
  let assigned = 0;
  const rows = split ? weights.map(({ key, color, weight }) => {
    cumulative += weight;
    const boundary = Math.round(used * (cumulative / total));
    const value = boundary - assigned;
    assigned = boundary;
    return { key, color, value };
  }) : [{ key: "used", color: colors.history, value: used }];
  rows.push({ key: "free", color: "var(--border-default)", value: Math.max(0, meter.max - used) });
  return { rows, used, max: meter.max, pct: Math.round(pct), split,
    estimated: pending || runtime.contextUsageSource !== "actual" };
}
