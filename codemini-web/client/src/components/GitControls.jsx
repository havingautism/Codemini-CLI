import { useEffect, useRef, useState } from "react";
import { Archive, ArrowDown, ArrowUp, Check, CircleNotch, DotsThree, Download, GitBranch, GitBranchPlus, Sparkle, Stop, Undo } from "@/lib/icons";
import { generateGitMessage } from "@/hooks/use-api";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./ui/dialog";
import { Button } from "./ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "./ui/popover";
import { SearchableSelect } from "./ui/searchable-select";
import { t } from "../../i18n/index.js";

const key = action => "git" + action[0].toUpperCase() + action.slice(1);
export const actionLabel = action => t(key(action));
const option = value => ({ value, label: value });

export function GitMore({ data, disabled, run }) {
  const [open, setOpen] = useState(false);
  const upstream = data.remotes.includes(data.remote) && data.target.startsWith("refs/heads/");
  const conflict = data.files.some(file => file.group === "conflicts");
  const actions = [
    ["fetch", Download, !data.remotes.length],
    ["pull", ArrowDown, !upstream || conflict],
    [data.upstream ? "push" : "publish", ArrowUp, !data.head || !data.branch || (data.upstream ? !upstream : !data.remotes.length)],
    ["create", GitBranchPlus, !data.head || conflict],
    ["stash", Archive, !data.head || conflict || !data.files.some(file => file.status !== "?")],
    ["applyStash", Archive, conflict || !data.stashes.length],
  ];
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button type="button" className="rail-tool" disabled={disabled} aria-label={t("gitMore")} title={t("gitMore")}><DotsThree size={17} /></button>
    </PopoverTrigger>
    <PopoverContent align="end" className="w-56 p-1.5">
      <div className="truncate px-2 py-1 text-xs text-muted-foreground" title={data.root}>
        {data.upstream || data.remotes.join(", ") || t("gitNoRemote")}
      </div>
      {actions.map(([action, Icon, blocked]) => <div key={action} className={action === "create" ? "mt-1 border-t border-(--separator) pt-1" : ""}>
        <button type="button" disabled={blocked} onClick={() => { setOpen(false); run({ action }); }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] enabled:hover:bg-(--bg-hover) disabled:opacity-45">
          <Icon size={15} />{actionLabel(action)}
        </button>
      </div>)}
    </PopoverContent>
  </Popover>;
}

export function GitCommit({ data, disabled, run, sessionId, onGenerationError }) {
  const draftKey = JSON.stringify(["git-message", data.root, data.current, sessionId]);
  const [message, setMessage] = useState(() => {
    try { return sessionStorage.getItem(draftKey) || ""; } catch { return ""; }
  });
  const [previous, setPrevious] = useState("");
  const [generating, setGenerating] = useState(false);
  const request = useRef(null);
  const input = useRef(null);
  useEffect(() => {
    setGenerating(false);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [data.stagedVersion, disabled]);
  function stopGeneration() {
    request.current?.abort();
    request.current = null;
    setGenerating(false);
  }
  function change(value) {
    setMessage(value);
    try {
      if (value) sessionStorage.setItem(draftKey, value);
      else sessionStorage.removeItem(draftKey);
    } catch { /* Draft storage is optional. */ }
  }
  const staged = data.files.some(file => file.staged);
  const conflict = data.files.some(file => file.group === "conflicts");
  const canGenerate = !disabled && !!data.stagedVersion && !conflict;
  const canCommit = !disabled && !generating && staged && !conflict && !!message.trim();
  const hint = t(conflict ? "gitConflictHint" : staged ? "gitCommitHint" : "gitNoStaged");
  const generateHint = generating ? t("gitStopGenerating") : !staged || conflict ? hint : t("gitGenerate");
  async function generate(event) {
    if (request.current) return stopGeneration();
    if (!canGenerate) return;
    const trigger = event.currentTarget;
    const controller = new AbortController();
    request.current = controller;
    setGenerating(true);
    onGenerationError(null);
    try {
      const result = await generateGitMessage(sessionId, data.stagedVersion, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.message?.trim()) throw new Error("Empty response");
      if (message && message !== result.message) setPrevious(message);
      change(result.message);
      if (document.activeElement === trigger) input.current?.focus();
    } catch (error) {
      if (!controller.signal.aborted) onGenerationError(error);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setGenerating(false);
      }
    }
  }
  function edit(value) {
    if (request.current) stopGeneration();
    setPrevious("");
    change(value);
  }
  async function commit() {
    if (canCommit && await run({ action: "commit", message })) edit("");
  }
  const tracking = t("gitAheadBehind").replace("{ahead}", data.ahead).replace("{behind}", data.behind);
  return <div className="git-commit">
    <div className="git-branch-line">
      <GitBranch size={14} className="shrink-0" />
      <div className="git-branch-select">
        <SearchableSelect value={data.current} disabled={disabled || !data.head} options={data.localBranches.map(option)}
          title={data.current + " · " + (data.upstream ? data.upstream + " · " + tracking : t("gitSwitch"))}
          onChange={name => { if (name !== data.current) run({ action: "switch", name }); }}
          searchPlaceholder={t("gitBranchSearch")} emptyText={t("gitBranchEmpty")}
          footer={{ label: "+ " + t("gitCreate"), onClick: () => run({ action: "create" }) }} />
      </div>
      {data.upstream && (data.behind > 0 || data.ahead > 0) && <span title={data.upstream + " · " + tracking} aria-label={tracking} className="flex shrink-0 items-center gap-0.5 tabular-nums">
        {data.behind > 0 && <><ArrowDown size={12} />{data.behind}</>}
        {data.ahead > 0 && <><ArrowUp size={12} />{data.ahead}</>}
      </span>}
      <span dir="rtl" className="ml-auto min-w-0 truncate" title={t("gitWorktree") + " · " + data.root}>
        <bdi>{data.root.split(/[\\/]/).at(-1)}</bdi>
      </span>
    </div>
    <div className="flex items-end gap-2">
      <div className="git-message-field panel-search-field" aria-busy={generating} onKeyDown={event => {
        if (event.key === "Escape" && generating && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          stopGeneration();
        }
      }}>
        <textarea ref={input} value={message} rows={1} maxLength={16000}
          placeholder={t(generating ? "gitGenerating" : "gitMessage")} aria-label={t("gitMessage")}
          disabled={disabled} onChange={event => edit(event.target.value)} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void commit();
            }
          }} />
        {previous && !generating && <button type="button" className="rail-tool" title={t("gitRestoreMessage")}
          aria-label={t("gitRestoreMessage")} disabled={disabled} onClick={() => { edit(previous); input.current?.focus(); }}>
          <Undo size={14} />
        </button>}
        <button type="button" className="rail-tool git-generate relative" disabled={!canGenerate && !generating}
          title={generateHint} aria-label={generating ? t("gitStopGenerating") : t("gitGenerate")} onClick={generate}>
          {generating ? <><CircleNotch className="motion-safe:animate-spin" size={18} />
            <Stop className="absolute" weight="fill" size={10} /></> : <Sparkle size={16} />}
        </button>
      </div>
      <span title={hint}><Button type="button" onClick={commit} disabled={!canCommit} size="sm">
        <Check size={14} />{t("gitCommit")}
      </Button></span>
    </div>
  </div>;
}

export function GitConfirmation({ data, request, onCancel, onConfirm }) {
  const { action, path } = request;
  const publish = action === "publish";
  const apply = action === "applyStash";
  const [name, setName] = useState(request.name || (publish ? data.remotes[0] : apply ? data.stashes[0].id : ""));
  const target = path || (action === "switch" ? name : ["pull", "push"].includes(action) ? data.upstream :
    publish ? name + "/" + data.branch : "");
  return <Dialog open onOpenChange={next => { if (!next) onCancel(); }}>
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{actionLabel(action)}</DialogTitle>
        <DialogDescription>{t(key(action) + "Hint").replace("{branch}", data.current)}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => { event.preventDefault(); onConfirm({ ...request, name: name.trim(), confirmed: true }); }}>
        <div className="my-4 grid min-w-0 gap-2 break-all text-[13px]">
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <GitBranch size={14} className="shrink-0" />
            <span className="max-w-[55%] truncate" title={data.current}>{data.current}</span>
            <span dir="rtl" className="min-w-0 flex-1 truncate text-left" title={data.root}><bdi>{data.root}</bdi></span>
          </div>
          {target && <div className="font-medium">{target}</div>}
          {action === "create" && <input autoFocus required className="h-9 w-full rounded-md border border-(--line) px-2"
            aria-label={t("gitNewBranch")} placeholder={t("gitNewBranch")} value={name} onChange={e => setName(e.target.value)} />}
          {(apply || (publish && data.remotes.length > 1)) && <SearchableSelect value={name} onChange={setName}
            options={apply ? data.stashes.map(s => ({ value: s.id, label: s.title, description: s.id.slice(0, 8) })) : data.remotes.map(option)}
            searchPlaceholder={actionLabel(action)} emptyText={t("gitClean")} />}
        </div>
        <DialogFooter className="flex-row justify-end">
          <Button type="button" variant="outline" onClick={onCancel}>{t("cancel")}</Button>
          <Button type="submit" variant={action === "discard" ? "destructive" : "default"} disabled={action === "create" && !name.trim()}>
            {actionLabel(action)}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
