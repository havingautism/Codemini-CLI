// Turns a failed Soul API call into a message the dialog can show in the UI language.
// `translate` is the i18n `t`, passed in so this stays importable from Node tests.
export function soulErrorMessage(err, translate, fallbackKey = "saveSoulFailed") {
  const code = typeof err?.code === "string" ? err.code : "";
  if (code.startsWith("soul_")) {
    const key = `soulError_${code}`;
    const translated = translate(key);
    if (translated && translated !== key) return translated;
  }
  return err?.message || translate(fallbackKey);
}

export function soulNameKey(value) {
  return String(value || "").trim().normalize("NFC").toLowerCase();
}
