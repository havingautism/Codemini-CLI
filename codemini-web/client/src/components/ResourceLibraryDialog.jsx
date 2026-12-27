import { createContext, useContext, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MagnifyingGlass, X } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { t } from "../../i18n/index.js";
import "./resource-library.css";

export const resourceDialogClass = "codemini-settings resource-library flex h-[min(90dvh,760px)] sm:h-[min(90dvh,732px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[900px]";

const LibraryContext = createContext({});

// Match the close glyph's 6px drawing and 1px stroke without shrinking the button.
export function SettingsSearchIcon() {
  return <MagnifyingGlass size={8} strokeWidth={3} aria-hidden="true" />;
}

export function ResourceLibraryDialog({ open, onOpenChange, title, description, children, className }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onEscapeKeyDown={event => {
          if (event.target?.matches?.("[data-resource-search]")) event.preventDefault();
        }}
        className={cn(resourceDialogClass, className)}>
        <LibraryContext.Provider value={{ title, description }}>
          {children}
        </LibraryContext.Provider>
      </DialogContent>
    </Dialog>
  );
}

export function ResourceNav({ idPrefix, options, value, onChange }) {
  return options.map(({ id, label, icon: Icon, count, group, title, disabled }) => (
    <div key={id} className="shrink-0">
      {group && <div className="hidden px-3 pb-2 pt-6 text-[13px] text-(--text-muted) sm:block">{group}</div>}
      <button type="button" id={idPrefix && `${idPrefix}-${id}`} className="resource-link"
        title={title || label} aria-pressed={value === id} disabled={disabled} onClick={() => onChange(id)}>
        {Icon && <Icon size={17} className="hidden shrink-0 sm:block" />}
        <span className="truncate">{label}</span>
        {count != null && <span className="ml-auto text-[12px] sm:text-[13px] font-normal text-(--text-muted)">{count}</span>}
      </button>
    </div>
  ));
}

export function ResourceLayout({ tabs, value, onChange, sidebar, query, onQueryChange, placeholder, children, footer, ...props }) {
  const { title, description } = useContext(LibraryContext);
  const [search, setSearch] = useState(false);
  const trigger = useRef(null);
  const searching = onQueryChange && (search || query);
  function closeSearch() {
    onQueryChange("");
    setSearch(false);
    trigger.current?.focus();
  }
  return (
    <>
      <DialogHeader className="settings-heading">
        <div className="settings-heading-row">
          <DialogTitle className="truncate" title={description}>{title}</DialogTitle>
          <div className="settings-sections">
            {tabs?.map(tab => (
              <button type="button" key={tab.id} disabled={tab.disabled}
                aria-pressed={value === tab.id} onClick={() => onChange(tab.id)}>{tab.label}</button>
            ))}
          </div>
          {onQueryChange && (
            <button type="button" ref={trigger} className="settings-search-trigger" title={placeholder}
              aria-label={placeholder} aria-expanded={!!searching}
              onClick={() => searching ? closeSearch() : setSearch(true)}>
              <SettingsSearchIcon />
            </button>
          )}
        </div>
      </DialogHeader>
      <div className="resource-body" {...props}>
        {sidebar && <div className="resource-nav">{sidebar}</div>}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {searching && (
            <div className="relative mb-3 shrink-0">
              <Input data-resource-search="" autoFocus aria-label={placeholder} placeholder={placeholder} value={query} className="pr-9"
                onChange={event => onQueryChange(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    closeSearch();
                  }
                }} />
              <button type="button" aria-label={t("close")} className="absolute inset-y-0 right-0 grid w-9 place-items-center" onClick={closeSearch}><X size={15} /></button>
            </div>
          )}
          {children}
        </div>
      </div>
      {footer && <div className="resource-footer">{footer}</div>}
    </>
  );
}
