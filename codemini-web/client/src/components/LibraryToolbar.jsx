import "./library-page.css";
import { useState } from "react";
import { GridFour, ListBullets, MagnifyingGlass, Plus } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingsSegmentedControl } from "./settings/SettingsSegmentedControl";

export function LibraryToolbar({
  filters, activeFilter, onFilter, query, onQueryChange, viewMode, onViewChange,
  sortMode, onSortChange, onCreate, createDisabled = false, labels, id,
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const expanded = searchOpen || !!query;
  return (
    <header className="library-toolbar flex flex-wrap items-center justify-between gap-3">
      <SettingsSegmentedControl
        idPrefix={id}
        label={labels.filters}
        value={activeFilter}
        onValueChange={onFilter}
        options={filters}
        className="w-fit max-w-full overflow-x-auto [&>button]:flex-none [&>button]:whitespace-nowrap [&>button]:px-3"
      />
      <div className="library-actions flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
        <div className={expanded ? "panel-search-field flex h-9 w-full items-center rounded-full bg-(--control-fill) sm:w-56" : "flex"}>
          <Button
            size="icon"
            variant="ghost"
            className="size-9 rounded-full"
            aria-label={labels.search}
            aria-expanded={expanded}
            onClick={() => {
              if (query) onQueryChange("");
              setSearchOpen(!expanded);
            }}
          >
            <MagnifyingGlass size={16} />
          </Button>
          {expanded && (
            <input
              type="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !query) setSearchOpen(false);
              }}
              aria-label={labels.search}
              placeholder={labels.search}
              className="min-w-0 flex-1 bg-transparent pr-3 text-[13px] text-foreground outline-none"
              autoFocus
            />
          )}
        </div>
        {onViewChange && <div className="settings-segmented flex gap-0.5 rounded-full p-0.5">
          {[["grid", GridFour], ["list", ListBullets]].map(([mode, Icon]) => (
            <button
              key={mode}
              type="button"
              className="settings-segmented-item grid size-8 place-items-center rounded-full text-muted-foreground"
              data-state={viewMode === mode ? "on" : "off"}
              aria-pressed={viewMode === mode}
              aria-label={labels[mode]}
              title={labels[mode]}
              onClick={() => onViewChange(mode)}
            >
              <Icon size={16} />
            </button>
          ))}
        </div>}
        {onSortChange && <Select value={sortMode} onValueChange={onSortChange}>
          <SelectTrigger aria-label={labels.sort} className="rounded-full border-0 bg-(--control-fill) px-3 text-[13px] shadow-none hover:bg-(--control-hover) data-[size=default]:h-9">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {labels.next && <SelectItem value="next">{labels.next}</SelectItem>}
            <SelectItem value="recent">{labels.recent}</SelectItem>
            <SelectItem value="title">{labels.title}</SelectItem>
          </SelectContent>
        </Select>}
        <Button disabled={createDisabled} onClick={onCreate} className="h-9 rounded-full px-3 text-[13px] sm:px-4">
          <Plus size={15} weight="bold" />
          {labels.create}
        </Button>
      </div>
    </header>
  );
}
