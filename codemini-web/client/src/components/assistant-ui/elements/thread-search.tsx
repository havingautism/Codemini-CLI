"use client";

import { useId, type ComponentProps } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { field, mono } from "./surfaces";

export interface SearchableThread {
  id: string;
  title: string;
  group?: string;
  preview?: string;
  disabled?: boolean;
  hint?: string;
}

// Results are ranked and paginated on the server, including full-text matches.
export function ThreadSearch({
  threads, query, activeId, onQueryChange, onActiveChange, onSelect,
  onClose, placeholder, closeLabel, inputRef, children, className, ...props
}: Omit<ComponentProps<"div">, "onSelect"> & {
  threads: readonly SearchableThread[];
  query: string;
  activeId?: string;
  onQueryChange: (value: string) => void;
  onActiveChange: (id: string) => void;
  onSelect: (id: string) => void;
  onClose: () => void;
  placeholder: string;
  closeLabel: string;
  inputRef: React.Ref<HTMLInputElement>;
}) {
  const listId = useId();
  const optionId = (id: string) => `${listId}-${id}`;
  const ordered = threads.filter(thread => !thread.disabled);
  const move = (delta: number) => {
    if (ordered.length === 0 || !onActiveChange) return false;
    const at = ordered.findIndex((thread) => thread.id === activeId);
    // activeId can be filtered out by the query; start from the edge the key implies
    const from = at === -1 ? (delta > 0 ? -1 : 0) : at;
    const next = ordered[(from + delta + ordered.length) % ordered.length];
    if (!next) return false;
    onActiveChange(next.id);
    document
      .getElementById(optionId(next.id))
      ?.scrollIntoView({ block: "nearest" });
    return true;
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      if (move(1)) event.preventDefault();
    } else if (event.key === "ArrowUp") {
      if (move(-1)) event.preventDefault();
    } else if (event.key === "Enter") {
      const active = ordered.find((thread) => thread.id === activeId);
      if (active && onSelect) {
        event.preventDefault();
        onSelect(active.id);
      }
    }
  };

  const row = (thread: SearchableThread) => {
    const className = cn(
      "flex min-w-0 flex-col gap-0.5 rounded-xl px-2 py-2 disabled:opacity-50 text-start transition-colors",
      thread.id === activeId
        ? "bg-foreground/[0.05]"
        : "hover:bg-foreground/[0.03]",
    );
    const content = (
      <>
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[13px]">
            {thread.title}
          </span>
        </span>
        {thread.preview && <span className="text-muted-foreground truncate text-xs">{thread.preview}</span>}
        {thread.group && <span className={cn(mono, "truncate text-muted-foreground")}>{thread.group}</span>}
      </>
    );

    return (
      <button
        key={thread.id}
        id={optionId(thread.id)}
        type="button"
        disabled={thread.disabled}
        title={thread.hint || thread.title}
        role="option"
        tabIndex={-1}
        aria-selected={thread.id === activeId}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          onActiveChange?.(thread.id);
          onSelect(thread.id);
        }}
        className={className}
      >
        {content}
      </button>
    );
  };

  return (
    <div
      data-slot="thread-search"
      className={cn(
        "flex min-h-0 flex-col gap-1.5 px-2.5 pb-2",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          field,
          "codemini-sidebar-search-field focus-within:ring-1 focus-within:ring-foreground/20 flex shrink-0 items-center gap-2 rounded-xl px-2.5 py-1.5",
        )}
      >
        <SearchIcon className="text-muted-foreground size-3.5 shrink-0" />
        <input
          ref={inputRef}
          maxLength={200}
          value={query}
          onChange={(event) => onQueryChange?.(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          aria-label={placeholder}
          role="combobox"
          aria-expanded={threads.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            ordered.some((thread) => thread.id === activeId)
              ? optionId(activeId!)
              : undefined
          }
          className="text-foreground/85 placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[13px] outline-none"
        />
        <button type="button" className="text-muted-foreground rounded-full p-1 hover:bg-foreground/10" aria-label={closeLabel} onClick={onClose}>
          <XIcon className="size-3.5" />
        </button>
      </div>
      <div className="min-h-0 overflow-y-auto">
        <div id={listId} role="listbox" aria-label={placeholder} className="flex flex-col gap-0.5">
          {threads.map(row)}
        </div>
        {children}
      </div>
    </div>
  );
}
