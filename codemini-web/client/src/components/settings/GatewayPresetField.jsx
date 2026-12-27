import { useRef, useState } from "react";
import { Command } from "cmdk";
import { CaretDown, CaretRight, Check, MagnifyingGlass, SlidersHorizontal, X } from "@/lib/icons";
import gatewayLogoSheet from "@/assets/gateway-provider-logos.png";
import GlideMenu from "@/components/beautiful-ui/GlideMenu.jsx";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { t } from "../../../i18n/index.js";
import catalog from "../../../../shared/gateway-provider-catalog.json";

const LOGO_COLS = 20;
const LOGO_ROWS = 17;

export function findGatewayPreset(id, protocol, baseUrl) {
  if (id === "custom") return undefined;
  const normalizedUrl = String(baseUrl || "").trim().replace(/\/+$/, "");
  const matches = (entry) => entry.protocol === protocol && entry.baseUrl === normalizedUrl;
  return catalog.providers.find((entry) => entry.id === id && matches(entry))
    || catalog.providers.find(matches);
}

const fieldShellClass = "gateway-field-shell flex h-9 min-h-9 w-full min-w-0 items-center rounded-(--radius-control) border border-(--border-strong) bg-(--bg-input) text-[13px] font-normal text-(--text-primary) transition-[border-color,background-color] outline-none hover:border-(--control-border-hover) hover:bg-(--bg-primary)";

const menuItemClass = "relative z-1 flex min-h-8 cursor-pointer items-center gap-2.5 rounded-(--radius-control) px-2.5 py-1.5 text-[13px] text-(--text-primary) outline-none transition-colors data-[selected=true]:bg-(--bg-hover) data-[disabled=true]:cursor-default data-[disabled=true]:text-(--text-muted) data-[disabled=true]:opacity-60";

const popoverSearchInputClass = "gateway-preset-search-input h-full min-w-0 flex-1 appearance-none rounded-none border-0 bg-transparent p-0 text-[13px] text-(--text-primary) shadow-none outline-none ring-0 placeholder:text-(--text-muted)";

function PopoverSearchBar({ value, onValueChange, label, placeholder }) {
  return (
    <div className="gateway-preset-search mb-1.5 flex h-8 items-center gap-2 rounded-(--radius-control) bg-(--bg-hover) px-2.5 text-(--text-muted)">
      <MagnifyingGlass size={14} aria-hidden="true" className="shrink-0" />
      <Command.Input
        value={value}
        onValueChange={onValueChange}
        aria-label={label}
        placeholder={placeholder}
        className={popoverSearchInputClass}
      />
      {value && (
        <button
          type="button"
          aria-label={t("projectClearSearch")}
          onClick={() => onValueChange("")}
          className="inline-flex size-5 min-h-0! min-w-0! shrink-0 items-center justify-center rounded-sm text-(--text-muted) transition-colors hover:text-(--text-primary)"
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

// Show the active connection separately from the models and profiles that use it.
export function ModelProviderSummary({ preset, baseUrl, protocol, disabled, onManage, title }) {
  let host = "";
  try {
    const parsed = new URL(baseUrl);
    if (["http:", "https:"].includes(parsed.protocol)) host = parsed.host;
  } catch { /* The connection form owns validation. */ }
  const name = preset?.name || (host ? t("gatewayPresetCustom") : t("modelProviderNotConfigured"));
  const protocolLabel = protocol === "anthropic" ? t("providerAnthropic")
    : protocol === "openai-compatible" ? t("providerOpenaiCompatible") : "";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-(--border-default) bg-(--bg-subtle) p-3">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <GatewayLogo index={preset?.logoIndex} custom={!preset} fallbackLabel={name} />
        <div className="min-w-0">
          <div className="text-xs text-(--text-muted)">{title || t("modelProviderActive")}</div>
          <div className="break-words text-[13px] font-medium text-(--text-primary)">{name}</div>
          {(protocolLabel || host) && <div className="break-all text-xs text-(--text-muted)">{[protocolLabel, host].filter(Boolean).join(" · ")}</div>}
        </div>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onManage}>{t("modelProviderManage")}</Button>
    </div>
  );
}

const available = catalog.providers.filter((item) => item.baseUrl);
const featured = [
  "deepseek", "openrouter", "alibaba-cn", "volcengine", "moonshotai-cn", "minimax-cn",
  "zai", "siliconflow-cn", "openai", "anthropic", "google", "modelscope",
].map((id) => available.find((item) => item.id === id)).filter(Boolean);

function providerHost(item) {
  try { return new URL(item.baseUrl || item.base_url).host; }
  catch { return ""; }
}

export function GatewayProviderPicker({ children, title, connections, selected, onSelect, disabled }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [browse, setBrowse] = useState(false);
  const body = useRef(null);
  const search = query.trim().toLowerCase();
  const source = connections || available;
  const results = search
    ? source.filter((item) => [item.name, item.id, providerHost(item)].join(" ").toLowerCase().includes(search))
    : browse || connections ? source : featured;
  const changeOpen = (next) => {
    setOpen(next);
    if (!next) {
      setQuery("");
      setBrowse(false);
    }
  };
  const select = (item) => {
    if (disabled) return;
    changeOpen(false);
    onSelect(item);
  };
  const card = (item) => {
    const chosen = selected === (item?.id ?? "custom");
    return (
      <button key={item?.id ?? "custom"} type="button" disabled={disabled}
        aria-current={chosen ? "true" : undefined}
        className={cn(
          "flex min-h-11 min-w-0 items-center gap-2.5 rounded-lg border border-(--border-default) bg-(--bg-subtle) px-3 py-2 text-left text-[13px] text-(--text-primary) transition-colors hover:border-(--control-border-hover) hover:bg-(--bg-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--text-primary)",
          chosen && "border-(--control-border-hover) bg-(--selected-bg)",
          !item && "w-full",
        )} onClick={() => select(item)}>
        {connections ? <ProviderLogo connection={item} /> :
          <GatewayLogo index={item?.logoIndex} fallbackLabel={item?.name} custom={!item} />}
        <span className="min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]">
          <span className="block font-medium">{item ? item.name || t("modelProviderNotConfigured") : t("gatewayPresetCustom")}</span>
          {connections && <span className="block truncate text-xs text-(--text-muted)">{providerHost(item)}</span>}
        </span>
        {chosen ? <Check size={14} aria-hidden="true" /> :
          <CaretRight size={14} aria-hidden="true" className="shrink-0 text-(--text-muted)" />}
      </button>
    );
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent closeOnOutsideClick className="library-dialog flex max-h-[88dvh] flex-col overflow-hidden p-0 sm:max-w-[38rem]">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="library-dialog-body flex min-h-0 flex-col overflow-y-auto">
          <div className="relative mb-3 shrink-0">
            <MagnifyingGlass aria-hidden="true" className="absolute top-1/2 left-3 -translate-y-1/2 text-(--text-muted)" size={14} />
            <Input type="search" autoComplete="off" className="h-9 pl-9"
              aria-label={t("gatewayPresetSearch")} placeholder={t("gatewayPresetSearch")} value={query}
              onChange={(event) => { setQuery(event.target.value); body.current?.scrollTo(0, 0); }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" && search && results.length === 1) {
                  event.preventDefault();
                  select(results[0]);
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  body.current?.querySelector("button")?.focus();
                }
              }} />
          </div>
          {!connections && !search && <>
            {card(null)}
            <div className="my-2 flex items-center justify-between gap-2 text-xs text-(--text-muted)">
              <span>{t(browse ? "providerAll" : "providerCommon")}</span>
              <button type="button" className="flex min-h-8 items-center gap-1 rounded-full px-2 hover:bg-(--control-hover) text-(--text-secondary) hover:text-(--text-primary)"
                onClick={() => { setBrowse(!browse); body.current?.scrollTo(0, 0); }}>
                {t(browse ? "providerCommon" : "providerAll")}
                {!browse && <span className="tabular-nums">{available.length}</span>}
                <CaretRight size={12} aria-hidden="true" />
              </button>
            </div>
          </>}
          <div ref={body} className="grid min-h-20 grid-cols-1 gap-2 overflow-y-auto overscroll-contain sm:grid-cols-2">
            {results.map(card)}
            {!results.length && <p role="status" className="col-span-full py-6 text-center text-xs text-(--text-muted)">{t("gatewayPresetEmpty")}</p>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function GatewayPresetField({ id, value, disabled, onSelect }) {
  return (
    <GatewayProviderPicker title={t("gatewayPreset")} selected={value?.id || "custom"} disabled={disabled} onSelect={onSelect}>
      <button id={id} type="button" disabled={disabled} className={cn(fieldShellClass, "gap-2.5 px-3 focus-visible:border-(--control-border-hover) disabled:opacity-50")}>
        <GatewayLogo index={value?.logoIndex} custom={!value} fallbackLabel={value?.name} />
        <span className="min-w-0 truncate">{value?.name || t("gatewayPresetCustom")}</span>
        <CaretRight size={14} aria-hidden="true" className="ml-auto shrink-0 text-(--text-muted)" />
      </button>
    </GatewayProviderPicker>
  );
}

export function GatewayModelField({ id, value, models = [], placeholder, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef(null);
  const search = query.trim().toLowerCase();
  const filtered = search
    ? models.filter((modelId) => modelId.toLowerCase().includes(search))
    : models;

  const choose = (modelId) => {
    onChange(modelId);
    setQuery("");
    setOpen(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <Popover open={open} onOpenChange={(next) => {
      setOpen(next);
      if (!next) setQuery("");
    }}>
      <PopoverAnchor asChild>
        <div
          className={cn(
            fieldShellClass,
            "focus-within:border-(--control-border-hover) focus-within:bg-(--bg-primary)",
            open && "border-(--control-border-hover) bg-(--bg-primary)",
            disabled && "pointer-events-none opacity-50",
          )}
        >
          <input
            ref={inputRef}
            id={id}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-autocomplete="list"
            value={value}
            disabled={disabled}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && !open) {
                e.preventDefault();
                setOpen(true);
              } else if (e.key === "Escape" && open) {
                e.preventDefault();
                setOpen(false);
              }
            }}
            className="min-w-0 flex-1 border-0 bg-transparent py-1.5 pl-3 pr-1 text-[13px] leading-5 text-(--text-primary) outline-none placeholder:text-(--text-muted) disabled:cursor-not-allowed"
          />
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t("gatewayChooseModel")}
              aria-expanded={open}
              disabled={disabled}
              className={cn(
                "relative inline-flex w-[38px] min-h-0! min-w-0! shrink-0 self-stretch items-center justify-center rounded-r-[7px] text-(--text-muted) transition-colors outline-none",
                "before:pointer-events-none before:absolute before:top-2 before:bottom-2 before:left-0 before:w-px before:bg-(--border-default)/70",
                "hover:bg-(--bg-hover)/55 hover:text-(--text-primary) focus-visible:bg-(--bg-hover)/55 focus-visible:text-(--text-primary)",
                "disabled:pointer-events-none disabled:opacity-50",
                open && "bg-(--bg-hover)/55 text-(--text-primary)",
              )}
            >
              <CaretDown
                size={14}
                aria-hidden="true"
                className={cn("transition-transform duration-150", open && "rotate-180")}
              />
            </button>
          </PopoverTrigger>
        </div>
      </PopoverAnchor>
      <PopoverContent align="start" sideOffset={6} className="w-(--radix-popover-trigger-width) max-w-[calc(100vw-2rem)] p-1.5">
        <Command label={t("gatewayChooseModel")} defaultValue={value} shouldFilter={false}>
            <PopoverSearchBar
              value={query}
              onValueChange={setQuery}
              label={t("gatewayModelSearch")}
              placeholder={t("gatewayModelSearch")}
            />
          <Command.List className="max-h-64 scroll-py-1 overflow-y-auto overscroll-contain">
            <GlideMenu className="flex flex-col gap-0.5">
              {!filtered.length && (
                <p className="px-2.5 py-3 text-center text-xs text-(--text-muted)">{t("gatewayModelEmpty")}</p>
              )}
              {filtered.map((modelId) => {
                const selected = value === modelId;
                return (
                  <Command.Item
                    key={modelId}
                    value={modelId}
                    data-menu-row
                    aria-current={selected ? "true" : undefined}
                    onSelect={() => choose(modelId)}
                    className={cn(menuItemClass, selected && "bg-(--selected-bg) font-medium")}
                  >
                    <span className="min-w-0 flex-1 break-all font-mono text-[12.5px] leading-5">{modelId}</span>
                    {selected && <Check size={14} aria-hidden="true" className="ml-auto shrink-0 text-(--text-primary)" />}
                  </Command.Item>
                );
              })}
            </GlideMenu>
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function ProviderLogo({ connection, className = "" }) {
  const preset = connection ? findGatewayPreset(connection.preset, connection.protocol, connection.base_url) : undefined;
  return <GatewayLogo className={className} index={preset?.logoIndex} custom={!connection || (!preset && !connection.base_url)} fallbackLabel={connection?.name || preset?.name} />;
}

function GatewayLogo({ index, custom = false, fallbackLabel = "", className = "" }) {
  if (custom) {
    return (
      <span
        aria-hidden="true"
        className={cn("inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-(--bg-hover) text-(--text-muted)", className)}
      >
        <SlidersHorizontal size={12} />
      </span>
    );
  }
  if (!Number.isInteger(index)) {
    const initial = String(fallbackLabel || "?").trim().slice(0, 1).toUpperCase() || "?";
    return (
      <span
        aria-hidden="true"
        className={cn("inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-(--bg-hover) text-[10px] font-semibold text-(--text-muted)", className)}
      >
        {initial}
      </span>
    );
  }
  const col = index % LOGO_COLS;
  const row = Math.floor(index / LOGO_COLS);
  const posX = (col / (LOGO_COLS - 1)) * 100;
  const posY = (row / (LOGO_ROWS - 1)) * 100;
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-5 shrink-0 rounded-[5px] bg-white bg-no-repeat shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)]", className)}
      style={{
        backgroundImage: `url("${gatewayLogoSheet}")`,
        backgroundPosition: `${posX}% ${posY}%`,
        backgroundSize: `${LOGO_COLS * 100}% ${LOGO_ROWS * 100}%`,
      }}
    />
  );
}
