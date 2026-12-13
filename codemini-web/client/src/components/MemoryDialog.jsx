import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  CaretDown,
  CaretRight,
  Folder,
  GridFour, User, Code, ListChecks,
  Tray,
  Trash,
  WarningCircle,
} from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { ResourceLibraryDialog, ResourceLayout, ResourceNav } from "@/components/ResourceLibraryDialog.jsx";
import { ConfirmDialog } from "@/components/ConfirmDialog.jsx";
import { cn } from "@/lib/utils";
import * as api from "@/hooks/use-api";
import { t } from "../../i18n/index.js";

const SCOPES = ["user", "project", "global"];
const FAMILIES = ["all", "personal", "repo", "coding", "procedure"];

function formatMemoryTime(value) {
  const time = Date.parse(value || "");
  if (!Number.isFinite(time)) return "";
  return new Date(time).toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function capitalizeLabel(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const MEMORY_KIND_LABEL_KEYS = {
  preference: "memoryKindPreference",
  convention: "memoryKindConvention",
  lesson: "memoryKindLesson",
  note: "memoryKindNote",
};

const MEMORY_LIFECYCLE_LABEL_KEYS = {
  observed: "memoryLifecycleObserved",
  operational: "memoryLifecycleOperational",
  longterm: "memoryLifecycleLongterm",
  archived: "memoryLifecycleArchived",
};

const MEMORY_FAMILY_LABEL_KEYS = {
  personal: "memoryFamilyPersonal",
  repo: "memoryFamilyRepo",
  coding: "memoryFamilyCoding",
  procedure: "memoryFamilyProcedure",
};

function memoryKindLabel(kind) {
  const normalized = String(kind || "note").trim().toLowerCase() || "note";
  const key = MEMORY_KIND_LABEL_KEYS[normalized];
  return key ? t(key) : capitalizeLabel(normalized);
}

function memoryFamilyLabel(family) {
  const normalized = String(family || "").trim().toLowerCase();
  if (!normalized || normalized === "all") return t("memoryFamilyAll");
  const key = MEMORY_FAMILY_LABEL_KEYS[normalized];
  return key ? t(key) : capitalizeLabel(normalized);
}

function memoryLifecycleLabel(lifecycle) {
  const normalized = String(lifecycle || "").trim().toLowerCase();
  if (!normalized) return "";
  const key = MEMORY_LIFECYCLE_LABEL_KEYS[normalized];
  return key ? t(key) : capitalizeLabel(normalized);
}

function scopeLabel(scope) {
  if (scope === "all") return t("allScopes");
  if (scope === "project") return t("projectScope");
  if (scope === "global") return t("globalScope");
  return t("userScope");
}

function memoryKey(memory, scope) {
  return `${memory?.projectDir || scope}:${memory?.id || ""}`;
}

function projectDisplayName(value) {
  return value === "__codemini_general__" ? t("generalChat") : value;
}

function projectDirsKey(projectDirs = []) {
  return Array.isArray(projectDirs)
    ? projectDirs
        .map((item) => String(item || "").trim())
        .filter(Boolean)
        .join("\n")
    : "";
}

function memoryDisplayParts(memory) {
  const summary = String(memory?.summary || "").trim();
  const content = String(memory?.content || "").trim();
  const title = summary || content || t("memory");
  const showPreview = Boolean(summary && content && content !== summary);
  return { title, preview: showPreview ? content : "" };
}

function MemoryCardSkeleton() {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-(--border-default) p-4">
      <div className="flex items-center gap-2">
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="h-4 w-10 rounded-md" />
      </div>
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-4/5" />
      <Skeleton className="h-px w-full" />
      <div className="flex items-center gap-1">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="ml-auto h-7 w-7 rounded-md" />
        <Skeleton className="h-7 w-7 rounded-md" />
      </div>
    </div>
  );
}

function percentLabel(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${Math.round(n * 100)}%` : "";
}

function countLabel(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? String(n) : "";
}

function MemoryDetailPane({ memory, scope }) {
  const content = String(memory.content || "").trim() || t("noPreview");
  const updatedLabel = formatMemoryTime(memory.updatedAt);
  const confidenceLabel = percentLabel(memory.confidence);
  const utilityLabel = percentLabel(memory.utilityScore ?? memory.utility_score);
  const hitsLabel = countLabel(memory.hitCount ?? memory.hit_count);
  const successLabel = countLabel(memory.successCount ?? memory.success_count);
  const family = String(memory.family || "").trim();
  const toolName = String(memory.toolName || memory.tool_name || "").trim();
  const environmentKey = String(memory.environmentKey || memory.environment_key || "").trim();
  const recallReason = String(memory.recallReason || "").trim();
  const evidence = memory.evidence && typeof memory.evidence === "object" ? memory.evidence : {};
  const failedApproach = String(evidence.failed_approach || "").trim();
  const workingApproach = String(evidence.working_approach || "").trim();
  const isCoding = family.toLowerCase() === "coding";

  return (
    <div className="px-3 pb-4 sm:px-5 sm:pb-5">
      <div className="flex flex-wrap gap-3 resource-caption text-(--text-muted)">
        <span>{scopeLabel(scope)}</span>
        {updatedLabel ? <span>{updatedLabel}</span> : null}
        {confidenceLabel ? <span>{confidenceLabel}</span> : null}
        {isCoding && utilityLabel ? <span>{t("memoryUtility")}: {utilityLabel}</span> : null}
        {hitsLabel ? <span>{t("memoryHits")}: {hitsLabel}</span> : null}
        {successLabel ? <span>{t("memoryVerified")}: {successLabel}</span> : null}
      </div>
      <div className="mt-3">
        <div className="flex flex-col gap-4 text-[14px] leading-6 text-(--text-primary)">
          <pre className="codemini-resource-detail-prose whitespace-pre-wrap break-words">{content}</pre>
          {isCoding && (toolName || environmentKey) ? (
            <section className="flex flex-col gap-1 text-[12px] text-(--text-muted)">
              {toolName ? <span>{t("memoryTool")}: {toolName}</span> : null}
              {environmentKey ? <span>{t("memoryEnvironment")}: {environmentKey}</span> : null}
            </section>
          ) : null}
          {recallReason ? (
            <details>
              <summary className="cursor-pointer resource-caption text-(--text-muted)">{t("memoryWhyRecalled")}</summary>
              <p>{recallReason}</p>
            </details>
          ) : null}
          {failedApproach || workingApproach ? (
            <section className="flex flex-col gap-2">
              {failedApproach ? (
                <div className="flex flex-col gap-1">
                  <h4 className="text-[11px] font-medium uppercase tracking-wide text-(--text-muted)">
                    {t("memoryFailedApproach")}
                  </h4>
                  <p>{failedApproach}</p>
                </div>
              ) : null}
              {workingApproach ? (
                <div className="flex flex-col gap-1">
                  <h4 className="text-[11px] font-medium uppercase tracking-wide text-(--text-muted)">
                    {t("memoryWorkingApproach")}
                  </h4>
                  <p>{workingApproach}</p>
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function MemoryGroupHeader({ name, count, collapsed, title, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-1.5 rounded-md px-0.5 py-1 text-left hover:bg-(--bg-hover)"
      title={title}
      aria-expanded={!collapsed}
    >
      <Folder size={13} className="shrink-0 text-(--text-muted)" />
      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-(--text-muted)">
        {name}
      </span>
      <span className="shrink-0 text-[12px] font-medium text-[var(--input-shell-accent)]">
        {count}
      </span>
      {collapsed ? (
        <CaretRight size={12} className="shrink-0 text-(--text-muted)" />
      ) : (
        <CaretDown size={12} className="shrink-0 text-(--text-muted)" />
      )}
    </button>
  );
}

function MemoryCard({ memory, scope, selected, deleting, onSelect, onDelete }) {
  const { title, preview } = memoryDisplayParts(memory);
  const handleDeleteClick = (event) => {
    event.stopPropagation();
    if (!deleting) onDelete(memory);
  };
  return (
    <article className={cn("min-w-0 border", selected
      ? "rounded-xl border-(--border-default) bg-(--bg-primary)"
      : "border-transparent border-b-(--border-default)")}>
      <div className="flex items-start gap-2 px-3 py-4 sm:px-5">
        <div role="button" tabIndex={0} onClick={() => onSelect(memory)}
          aria-expanded={selected}
          onKeyDown={event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onSelect(memory);
            }
          }}
          className="min-w-0 flex-1 cursor-pointer rounded-md">
          <div className="flex flex-wrap items-center gap-2">
            <span className="line-clamp-2 max-w-full resource-name" title={title}>{title}</span>
            {memory.family && <Badge variant="outline">{memoryFamilyLabel(memory.family)}</Badge>}
            {memory.pinned && <Badge variant="secondary">{t("pinned")}</Badge>}
            {selected && <Badge variant="outline">{memoryKindLabel(memory.kind || "note")}</Badge>}
            {selected && memory.lifecycle && <Badge variant="secondary">{memoryLifecycleLabel(memory.lifecycle)}</Badge>}
            {selected ? <CaretDown size={14} /> : <CaretRight size={14} />}
          </div>
          {!selected && preview && <p className="resource-description line-clamp-2">{preview}</p>}
        </div>
        <Button variant="ghost" size="icon-sm" disabled={deleting} className="text-(--text-muted) hover:text-(--accent-red)"
          onClick={handleDeleteClick} aria-label={t("delete")} title={t("delete")}><Trash size={15} /></Button>
      </div>
      {selected && <MemoryDetailPane memory={memory} scope={scope} />}
    </article>
  );
}

export function MemoryDialog({ open, onOpenChange, projectDirs = [] }) {
  const [memoryScope, setMemoryScope] = useState("user");
  const [memoryFamily, setMemoryFamily] = useState("all");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [deletingId, setDeletingId] = useState("");
  const [pendingDelete, setPendingDelete] = useState(null);
  const [selectedItem, setSelectedItem] = useState(null);
  const [collapsedProjects, setCollapsedProjects] = useState(() => new Set());
  const loadSeq = useRef(0);

  const scope = memoryScope;
  const setScope = setMemoryScope;
  const trimmedQuery = debouncedQuery;
  const projectKey = projectDirsKey(projectDirs);
  const requestProjectDirs = useMemo(
    () => (projectKey ? projectKey.split("\n") : []),
    [projectKey],
  );


  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadEntries = useCallback(async () => {
    const requestId = ++loadSeq.current;
    setLoading(true);
    setError("");
    try {
      const result = await api.fetchMemories({
        scope,
        query: trimmedQuery,
        projectDirs: requestProjectDirs,
      });
      if (requestId !== loadSeq.current) return;
      if (result?.error) throw new Error(result.message || t("memoryLoadFailed"));
      const nextItems = Array.isArray(result.items) ? result.items : [];
      setItems(nextItems);
    } catch (err) {
      if (requestId !== loadSeq.current) return;
      setItems([]);
      setError(err.message || t("memoryLoadFailed"));
    } finally {
      if (requestId === loadSeq.current) setLoading(false);
    }
  }, [scope, trimmedQuery, requestProjectDirs]);

  useEffect(() => {
    if (!open) return;
    loadEntries();
  }, [open, loadEntries]);

  const visibleItems = useMemo(() => {
    if (memoryFamily === "all") return items;
    return items.filter((item) => String(item.family || "").toLowerCase() === memoryFamily);
  }, [items, memoryFamily]);

  const kindCounts = useMemo(() => {
    const counts = visibleItems.reduce((acc, item) => {
      const kind = item?.kind || "note";
      acc[kind] = (acc[kind] || 0) + 1;
      return acc;
    }, {});
    return Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));
  }, [visibleItems]);

  const groupedItems = useMemo(() => {
    if (scope !== "project") return { regular: visibleItems, projectGroups: [] };
    const projectGroups = [];
    const groupIndex = new Map();
    for (const item of visibleItems) {
      const key = item.projectDir || "__current_project__";
      if (!groupIndex.has(key)) {
        const group = {
          key,
          name: projectDisplayName(item.projectName || t("projectScope")),
          items: [],
        };
        groupIndex.set(key, group);
        projectGroups.push(group);
      }
      groupIndex.get(key).items.push(item);
    }
    return { regular: [], projectGroups };
  }, [visibleItems, scope]);

  const toggleProjectGroup = useCallback((key) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleDelete = (item) => {
    if (!item?.id) return;
    setPendingDelete(item);
  };

  const confirmDelete = async () => {
    const item = pendingDelete;
    if (!item?.id || deletingId) return;
    setDeletingId(memoryKey(item, scope));
    setError("");
    try {
      const result = await api.forgetMemory(scope, item.id, item.projectDir);
      if (result?.error) {
        throw new Error(result.message || t("deleteFailed"));
      }
      setPendingDelete(null);
      await loadEntries();
    } catch (err) {
      setError(err.message || t("deleteFailed"));
    } finally {
      setDeletingId("");
    }
  };

  const renderCard = (item) => (
    <MemoryCard
      key={memoryKey(item, scope)}
      memory={item}
      scope={scope}
      selected={memoryKey(item, scope) === memoryKey(selectedItem, scope)}
      deleting={deletingId === memoryKey(item, scope)}
      onSelect={next => setSelectedItem(memoryKey(next, scope) === memoryKey(selectedItem, scope) ? null : next)}
      onDelete={handleDelete}
    />
  );

  return (
    <>
      <ResourceLibraryDialog
        open={open}
        onOpenChange={onOpenChange}
        title={t("memoryManagement")}
        description={t("memoryPanelHint")}
      >
        <ResourceLayout
          tabs={SCOPES.map(id => ({ id, label: scopeLabel(id) }))}
          value={scope} onChange={next => { setSelectedItem(null); setScope(next); }}
          query={query} onQueryChange={setQuery} placeholder={t("searchMemories")}
          sidebar={<ResourceNav idPrefix="memory-family" value={memoryFamily} onChange={setMemoryFamily}
            options={FAMILIES.map(id => ({
              id, label: memoryFamilyLabel(id),
              icon: { all: GridFour, personal: User, repo: Folder, coding: Code, procedure: ListChecks }[id],
              count: id === "all" ? items.length : items.filter(item => item.family?.toLowerCase() === id).length,
            }))} />}
          footer={<>
            <span className="mr-auto resource-caption text-(--text-muted)">{scopeLabel(scope)} · {visibleItems.length} {t("items")}</span>
            <Button variant="outline" onClick={() => onOpenChange(false)}>{t("close")}</Button>
          </>}>
          <div className="mb-4 flex items-center gap-3">
            <h3 className="shrink-0 text-[17px] font-semibold">{memoryFamilyLabel(memoryFamily)}</h3>
            <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto resource-caption text-(--text-muted)">
              {kindCounts.map(([kind, count]) => <span key={kind} className="whitespace-nowrap">{memoryKindLabel(kind)} {count}</span>)}
            </div>
            <Button variant="ghost" onClick={loadEntries} disabled={loading} size="icon-sm" title={t("refresh")} aria-label={t("refresh")}>
              <ArrowClockwise className={cn(loading && "animate-spin")} />
            </Button>
          </div>
          {error ? (
            <Alert variant="destructive">
              <WarningCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className="resource-scroll" key={scope + memoryFamily}>
            {loading ? (
              <div className="grid gap-2">
                <MemoryCardSkeleton />
                <MemoryCardSkeleton />
                <MemoryCardSkeleton />
              </div>
            ) : visibleItems.length === 0 ? (
              <Empty className="rounded-lg py-10">
                <Tray size={28} className="mb-2 text-(--text-muted)" aria-hidden />
                <EmptyDescription className="text-[13px] text-(--text-primary)">
                  {trimmedQuery || memoryFamily !== "all" ? t("noMatches") : t("noMemories")}
                </EmptyDescription>
                <EmptyDescription className="text-[11px] text-(--text-muted)">
                  {t("noMemoriesHint")}
                </EmptyDescription>
              </Empty>
            ) : (
              <div className="flex flex-col gap-1">
                {groupedItems.regular.map(renderCard)}
                {groupedItems.projectGroups.map((group) => {
                  const collapsed = collapsedProjects.has(group.key);
                  return (
                    <div key={group.key} className="flex flex-col gap-1.5">
                      <MemoryGroupHeader
                        name={group.name}
                        count={group.items.length}
                        collapsed={collapsed}
                        title={group.key}
                        onClick={() => toggleProjectGroup(group.key)}
                      />
                      {!collapsed ? (
                        <div className="ml-2 grid gap-2 border-l border-(--border-default) pl-3">
                          {group.items.map(renderCard)}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </ResourceLayout>
      </ResourceLibraryDialog>

      <ConfirmDialog
        open={!!pendingDelete}
        title={t("deleteMemoryConfirm")}
        description={
          pendingDelete
            ? t("deleteMemoryDescription").replace(
                "{{summary}}",
                pendingDelete.summary || pendingDelete.id || "",
              )
            : ""
        }
        loading={Boolean(deletingId)}
        onOpenChange={(next) => {
          if (!next && !deletingId) setPendingDelete(null);
        }}
        onConfirm={confirmDelete}
      />
    </>
  );
}
