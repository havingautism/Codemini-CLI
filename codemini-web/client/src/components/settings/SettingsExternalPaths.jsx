import { useEffect, useState } from "react";
import { Plus, Trash, WarningCircle } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { SettingsSection } from "@/components/settings/SettingsSection.jsx";
import * as api from "@/hooks/use-api";
import { t } from "../../../i18n/index.js";

function isAbsolutePath(value) {
  const text = String(value || "").trim();
  return /^[\\/]/.test(text) || /^[A-Za-z]:[\\/]/.test(text);
}

export function SettingsExternalPaths({ active, sessionId }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.fetchExternalDirectoryGrants(sessionId);
      if (result?.error) throw new Error(result.message || t("externalPathsLoadFailed"));
      setData(result);
    } catch (loadError) {
      setError(loadError?.message || t("externalPathsLoadFailed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (active) load();
  }, [active, sessionId]);

  const mutate = async (key, action) => {
    setBusy(key);
    setError("");
    try {
      const result = await action();
      if (result?.error) throw new Error(result.message || t("externalPathsSaveFailed"));
      setData((previous) => ({ ...previous, ...result }));
      return true;
    } catch (mutateError) {
      setError(mutateError?.message || t("externalPathsSaveFailed"));
      return false;
    } finally {
      setBusy("");
    }
  };

  const add = async () => {
    const target = draft.trim();
    if (!isAbsolutePath(target)) {
      setError(t("externalPathsNeedAbsolute"));
      return;
    }
    if (await mutate("add", () => api.addExternalDirectoryGrant(sessionId, target))) setDraft("");
  };

  const paths = Array.isArray(data?.paths) ? data.paths : [];
  const configured = Array.isArray(data?.configured) ? data.configured : [];

  return (
    <SettingsSection title={t("externalDirectories")} description={t("externalDirectoriesHelp")}>
      {error ? (
        <div className="flex items-start gap-2 rounded-lg bg-(--accent-red-bg) px-3 py-2.5 text-[12px] text-(--accent-red)">
          <WarningCircle size={16} className="mt-0.5" weight="fill" />
          <span>{error}</span>
        </div>
      ) : null}

      {data?.projectDir ? (
        <p className="truncate text-[11px] text-(--text-muted)" title={data.projectDir}>
          {t("externalPathsProject")}: {data.projectDir}
        </p>
      ) : null}

      <div className="flex flex-col gap-1.5">
        {loading && !data ? <Spinner className="size-4" /> : null}
        {!loading && !error && paths.length === 0 && configured.length === 0 ? (
          <p className="rounded-lg border border-dashed border-(--border-default) px-3 py-2.5 text-[12px] text-(--text-muted)">
            {t("externalPathsEmpty")}
          </p>
        ) : null}
        {paths.map((item) => (
          <div
            key={item.path}
            className="flex items-center gap-2 rounded-lg border border-(--border-default) bg-(--bg-subtle) px-3 py-2"
          >
            <span className="min-w-0 flex-1 break-all font-mono text-[12px] text-(--text-primary)" title={item.path}>
              {item.path}
            </span>
            <span className="shrink-0 rounded-md bg-(--badge-bg) px-1.5 py-0.5 text-[11px] text-(--text-muted)">
              {t("externalPathsScopeProject")}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`${t("delete")} ${item.path}`}
              disabled={loading || Boolean(busy)}
              onClick={() => mutate(item.path, () => api.deleteExternalDirectoryGrant(sessionId, item.path))}
            >
              {busy === item.path ? <Spinner className="size-3.5" /> : <Trash size={15} />}
            </Button>
          </div>
        ))}
        {configured.map((item, index) => (
          <div
            key={`config:${index}:${item.resource}`}
            className="flex items-center gap-2 rounded-lg border border-(--border-default) px-3 py-2"
          >
            <span className="min-w-0 flex-1 break-all font-mono text-[12px] text-(--text-secondary)">{item.resource}</span>
            <span className="shrink-0 rounded-md bg-(--badge-bg) px-1.5 py-0.5 text-[11px] text-(--text-muted)">
              {t("externalPathsScopeGlobal")}
            </span>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && draft.trim()) {
              event.preventDefault();
              add();
            }
          }}
          placeholder={t("externalPathsPlaceholder")}
          aria-label={t("externalDirectoryPath")}
          disabled={loading || Boolean(busy)}
          className="font-mono text-[12px]"
        />
        <Button type="button" variant="outline" size="sm" onClick={add} disabled={loading || Boolean(busy) || !draft.trim()}>
          {busy === "add" ? <Spinner className="size-3.5" /> : <Plus size={15} />}
          {t("externalDirectoryAdd")}
        </Button>
      </div>
      {data?.otherSavedGrants > 0 ? (
        <p className="text-[11px] text-(--text-muted)">
          {t("externalPathsOtherGrants").replace("{count}", String(data.otherSavedGrants))}
        </p>
      ) : null}
    </SettingsSection>
  );
}
