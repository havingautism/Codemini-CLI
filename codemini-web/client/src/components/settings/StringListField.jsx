import { useState } from "react";
import { Plus, X } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { t } from "../../../i18n/index.js";

export function StringListField({ id, label, value, onChange, disabled }) {
  const [raw, setRaw] = useState(false);
  let items;
  try {
    items = JSON.parse(value || "[]");
  } catch {
    items = null;
  }
  const valid = Array.isArray(items) && items.every(item => typeof item === "string");
  const update = next => onChange(JSON.stringify(next));
  return (
    <div className="grid gap-2">
      {raw || !valid ? (
        <Textarea id={id} value={value} disabled={disabled} aria-invalid={!valid}
          className="min-h-24 font-mono text-xs" onChange={event => onChange(event.target.value)} />
      ) : items.map((item, index) => (
        <div key={index} className="flex items-center gap-1">
          <Input id={index ? id + "-" + index : id} aria-label={label + " " + (index + 1)}
            disabled={disabled} value={item} className="min-w-0 font-mono text-xs"
            onChange={event => update(items.map((s, i) => i === index ? event.target.value : s))} />
          <Button type="button" variant="ghost" size="icon-sm" disabled={disabled}
            aria-label={t("removeListValue") + " " + (index + 1)}
            onClick={() => update(items.filter((_, i) => i !== index))}><X size={14} /></Button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        {!raw && valid && <Button type="button" size="sm" variant="outline" disabled={disabled}
          onClick={() => {
            update([...items, ""]);
            requestAnimationFrame(() => document.getElementById(items.length ? id + "-" + items.length : id)?.focus());
          }}><Plus size={14} />{t("addListValue")}</Button>}
        <button type="button" className="text-xs text-(--text-muted) hover:text-(--text-primary)"
          disabled={!valid} onClick={() => setRaw(!raw)}>{raw || !valid ? t("listView") : t("editListJson")}</button>
      </div>
    </div>
  );
}
