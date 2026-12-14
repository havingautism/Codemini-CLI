import { resourceDialogClass } from "./ResourceLibraryDialog.jsx";
import { MagnifyingGlass, PlugsConnected, SlidersHorizontal, Brain, Globe, Database, Sun, CaretDown } from "@/lib/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SettingsSecretField } from '@/components/settings/SettingsSecretField.jsx';
import { hasConfiguredSecret, secretSettingWrite } from '@/lib/secret-settings.js';
import { getDecisionProviderStatus } from '@/lib/decision-provider-status.js';
import { TASK_DECISION_ASSISTANT_AVAILABLE } from '@core/harness/availability.js';
import {
  isWebConfigReadOnly, MODEL_CONNECTION_KEYS, modelConnectionChanged, validateModelConnection, validateWebConfigValue,
} from '../../../shared/web-config-policy.js';
import { useState, useEffect, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import * as api from "@/hooks/use-api";
import { Spinner } from "@/components/ui/spinner";
import { t } from "../../i18n/index.js";
import { ReasoningControlsPanel } from "@/components/ReasoningControls.jsx";
import {
  normalizeReasoningAuto,
  normalizeReasoningEffort,
  normalizeReasoningEnabled,
} from "@/lib/reasoning-controls.js";
import { buildSettingsFields } from "@/lib/settings-config.js";
import {
  SETTINGS_TABS,
  getSettingsOptions,
  usesWindowsHostShell,
} from "@/lib/settings-options.js";
import { StringListField } from "@/components/settings/StringListField.jsx";
import { SettingsField } from "@/components/settings/SettingsField.jsx";
import { WindowsSandboxSetup } from "@/components/settings/WindowsSandboxSetup.jsx";
import { SettingsExternalPaths } from "@/components/settings/SettingsExternalPaths.jsx";
import { SettingsProfileConnections } from "@/components/settings/SettingsProfileConnections.jsx";
import { changesActiveProfileDestination, prepareModelProfileDraft } from "@/lib/model-profile-draft.js";
import { SettingsModelProfiles } from "@/components/settings/SettingsModelProfiles.jsx";
import { validateModelProfileSettings } from "@core/model-profiles.js";
import { SettingsSection } from "@/components/settings/SettingsSection.jsx";
import { SettingsSegmentedControl } from "@/components/settings/SettingsSegmentedControl.jsx";
import { SettingsChoiceList } from "@/components/settings/SettingsChoiceList.jsx";
import { SettingsProviderCards } from "@/components/settings/SettingsProviderCards.jsx";
import { SettingsPercentField } from "@/components/settings/SettingsPercentField.jsx";
import { SettingsStorage } from "@/components/settings/SettingsStorage.jsx";
import { ConfirmDialog } from "@/components/ConfirmDialog.jsx";
import { SettingsAppearance } from "@/components/settings/SettingsAppearance.jsx";
import { findGatewayPreset, GatewayModelField, GatewayPresetField, ModelProviderSummary } from "@/components/settings/GatewayPresetField.jsx";
import { applyAppearance, readAppearance } from "@/lib/ui-appearance.js";

function sandboxFieldNote(sandboxMode, availability) {
  if (availability?.hostFallback) return t("shellSandboxHostFallbackDesc");
  if (!availability || sandboxMode === "danger-full-access") return "";
  if (availability.backend === "os") {
    if (availability.osKind === "landlock") return t("shellSandboxOsLandlockDesc");
    if (availability.osKind === "windows-sandbox") return t("shellSandboxOsWindowsDesc");
    return t("shellSandboxOsSeatbeltDesc");
  }
  if (availability.confineAvailable === false) {
    return t(availability.platform === "win32" ? "shellSandboxWindowsFallbackDesc" : "shellSandboxUnavailableDesc");
  }
  return "";
}

function getNestedValue(obj, path) {
  return path.split(".").reduce((o, k) => o?.[k], obj);
}

function isSwitchField(field) {
  return field.control === "switch";
}

function isTaskDecisionField(field) {
  return field.path.startsWith("harness.")
    && field.path !== "harness.provider"
    && !field.path.startsWith("harness.providers.");
}

function buildFieldsByPath(fields) {
  return new Map(fields.map((field) => [field.path, field]));
}

function numberFieldValue(field, value) {
  return field.nullable && (value == null || value === "") ? null : Number(value);
}

function normalizeDraftValue(path, value, fieldsByPath) {
  if (path.endsWith("reasoning_enabled")) {
    return normalizeReasoningEnabled(value);
  }
  if (path.endsWith("reasoning_auto")) {
    return normalizeReasoningAuto(value);
  }
  if (path.endsWith("reasoning_effort")) {
    return normalizeReasoningEffort(value);
  }
  const field = fieldsByPath.get(path);
  if (field && isSwitchField(field)) {
    return field.onValue != null
      ? (value === true || value === field.onValue ? field.onValue : field.offValue)
      : value === true || value === "true";
  }
  if (field?.control === "number" || field?.control === "percent") {
    const num = numberFieldValue(field, value);
    return num === null || Number.isFinite(num) ? num : value;
  }
  return value;
}

function getBaselineValue(path, config, fieldsByPath) {
  if (!config) return undefined;
  if (/^model\.(?:fast_)?reasoning_(?:enabled|auto|effort)$/.test(path)) {
    return normalizeDraftValue(path, getNestedValue(config, path), fieldsByPath);
  }
  const field = fieldsByPath.get(path);
  const raw = getNestedValue(config, path);
  if (path === "policy.shell_denies") return Array.isArray(raw) ? raw.join("\n") : "";
  if (field && isSwitchField(field)) {
    if (field.onValue != null) return raw === field.onValue ? field.onValue : field.offValue;
    return raw === true || raw === "true";
  }
  if (field?.control === "number" || field?.control === "percent") {
    return numberFieldValue(field, raw);
  }
  if (Array.isArray(raw) || (raw && typeof raw === "object")) {
    return JSON.stringify(raw);
  }
  return String(raw ?? "");
}

function isSameAsBaseline(path, value, config, fieldsByPath) {
  if (fieldsByPath.get(path)?.type === "password") return secretSettingWrite(value) === undefined;
  if (!config) return false;
  if (path === "model_profiles") return JSON.stringify(value) === JSON.stringify(config.model_profiles);
  return (
    normalizeDraftValue(path, value, fieldsByPath) ===
    getBaselineValue(path, config, fieldsByPath)
  );
}

function pruneChanges(changes, config, fieldsByPath) {
  if (!config || !changes || Object.keys(changes).length === 0) {
    return changes;
  }
  const next = { ...changes };
  for (const path of Object.keys(next)) {
    if (isSameAsBaseline(path, next[path], config, fieldsByPath)) {
      delete next[path];
    }
  }
  return next;
}

const settingsTab = id => SETTINGS_TABS.find(tab => tab.id === id);
const groupIcons = { connection: PlugsConnected, execution: SlidersHorizontal, context: Brain, web: Globe, storage: Database, appearance: Sun };
const groups = [
  { labelKey: "modelsAndApi", ids: ["connection", "model", "model-assignments"] },
  { labelKey: "executionAndAccess", ids: ["execution", "decision", "policy", "shell"] },
  ...["context", "web", "storage", "appearance"].map(id => ({ labelKey: settingsTab(id).labelKey, ids: [id] })),
];
const advanced = field => ["gateway.timeout_ms", "gateway.max_retries"].includes(field.path);

function ConnectionCheck({ changed }) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState(null);
  async function check() {
    setChecking(true);
    setResult(null);
    try {
      setResult(await api.testSavedConnection());
    } catch {
      setResult({ ok: false });
    } finally {
      setChecking(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-(--text-muted)">
      <Button variant="outline" size="sm" onClick={check} disabled={checking || changed}>
        {t(checking ? "checkingModel" : "checkSavedModel")}
      </Button>
      <span role="status">{changed ? t("saveBeforeTest") : result?.ok
        ? `${t("modelConnected")} · ${result.elapsedMs} ms` : result ? t("modelCheckFailed") : ""}</span>
    </div>
  );
}

export function ConfigDialog({
  open,
  onOpenChange,
  status = null,
  sessionId = "",
  sandboxAvailability = null,
  sandboxMode: runtimeSandboxMode = "",
  onSaved,
  reasoningSyncKey = "",
}) {
  const SETTINGS_FIELDS = useMemo(() => buildSettingsFields(), []);
  const fieldsByPath = useMemo(
    () => buildFieldsByPath(SETTINGS_FIELDS),
    [SETTINGS_FIELDS],
  );

  const [config, setConfig] = useState(null);
  const [changes, setChanges] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [activeTab, setActiveTab] = useState("connection");
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const group = groups.find(item => item.ids.includes(activeTab));
  const [compactLayout, setCompactLayout] = useState(() => window.matchMedia("(max-width: 639px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 639px)");
    const updateLayout = () => setCompactLayout(media.matches);
    updateLayout();
    media.addEventListener("change", updateLayout);
    return () => media.removeEventListener("change", updateLayout);
  }, []);
  const [appearanceBaseline, setAppearanceBaseline] = useState(readAppearance);
  const [appearanceDraft, setAppearanceDraft] = useState(readAppearance);
  const [configLoading, setConfigLoading] = useState(false);
  const [pendingWarning, setPendingWarning] = useState(null);
  const [confirmModelRouting, setConfirmModelRouting] = useState(false);
  const [powerShellVersions, setPowerShellVersions] = useState(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setConfigLoading(true);
    setChanges({});
    setPendingWarning(null);
    setConfirmModelRouting(false);
    setPowerShellVersions(null);
    setSaveError("");
    setActiveTab("connection");
    setSearch("");
    setConfirmDiscard(false);
    setSearchOpen(false);
    const appearance = readAppearance();
    setAppearanceBaseline(appearance);
    setAppearanceDraft(appearance);
    api
      .fetchConfig()
      .then((cfg) => {
        if (!cancelled) setConfig(cfg);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !reasoningSyncKey) return;
    let cancelled = false;
    api
      .fetchConfig()
      .then((cfg) => {
        if (cancelled) return;
        setChanges((prev) => {
          const hasReasoningDraft =
            "model.reasoning_enabled" in prev ||
            "model.reasoning_auto" in prev ||
            "model.reasoning_effort" in prev;
          if (!hasReasoningDraft) {
            setConfig(cfg);
          }
          return pruneChanges(prev, cfg, fieldsByPath);
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, reasoningSyncKey, fieldsByPath]);

  const handleChange = (path, value) => {
    setChanges((prev) => {
      const next = { ...prev, [path]: value };
      if (isSameAsBaseline(path, value, config, fieldsByPath)) {
        delete next[path];
      }
      return next;
    });
  };

  const getValue = (path) => {
    if (path in changes) return changes[path];
    if (path === "policy.shell_denies") return getBaselineValue(path, config, fieldsByPath) ?? "";
    const value = config ? getNestedValue(config, path) : "";
    if (Array.isArray(value) || (value && typeof value === "object")) {
      return JSON.stringify(value);
    }
    return String(value ?? "");
  };
  const gatewayPreset = findGatewayPreset(getValue("gateway.preset"), getValue("sdk.provider"), getValue("gateway.base_url"));
  const lockedGatewayPreset = gatewayPreset?.id === getValue("gateway.preset") ? gatewayPreset : null;
  const setGatewayPreset = (preset) => {
    if (!preset) {
      handleChange("gateway.preset", "custom");
      return;
    }
    setChanges((prev) => {
      const next = { ...prev };
      const values = { "gateway.preset": preset.id, "gateway.base_url": preset.baseUrl, "sdk.provider": preset.protocol };
      if (modelConnectionChanged({ gateway: { base_url: getValue("gateway.base_url") }, sdk: { provider: getValue("sdk.provider") } }, values)) {
        delete next["gateway.api_key"];
        // Profiles own model IDs. Changing their shared gateway should not
        // also require replacing the dormant legacy defaults.
        if (!(prev.model_profiles ?? config?.model_profiles)?.enabled) {
          if (!preset.models?.includes(getValue("model.name"))) values["model.name"] = "";
          if (!preset.models?.includes(getValue("model.fast_name"))) values["model.fast_name"] = "";
        }
      }
      for (const [path, value] of Object.entries(values)) {
        if (isSameAsBaseline(path, value, config, fieldsByPath)) delete next[path];
        else next[path] = value;
      }
      return next;
    });
  };

  const getBooleanValue = (path) => {
    const field = fieldsByPath.get(path);
    const value = getValue(path);
    if (field?.onValue != null) return value === field.onValue || value === true;
    return value === true || value === "true";
  };
  const availability = sandboxAvailability || status?.sandboxAvailability || null;
  const sandboxMode = runtimeSandboxMode || availability?.mode || getValue("sandbox.mode");
  const windowsHost = usesWindowsHostShell({ availability });
  useEffect(() => {
    if (!open || activeTab !== "shell" || !windowsHost) return;
    const controller = new AbortController();
    api.fetchWindowsSandboxPowerShellVersions(controller.signal).then((versions) => {
      if (!controller.signal.aborted) setPowerShellVersions(versions);
    }).catch(() => {});
    return () => controller.abort();
  }, [open, activeTab, windowsHost]);

  const jevKeyDraft = changes["harness.providers.jev.api_key"];
  const hasJevKey = jevKeyDraft === null
    ? false
    : Boolean(secretSettingWrite(jevKeyDraft)) || hasConfiguredSecret(config, "harness.providers.jev.api_key");
  const decisionProvider = getValue("harness.provider");
  const decisionProviderStatus = getDecisionProviderStatus({
    provider: decisionProvider,
    baseUrl: getValue(`harness.providers.${decisionProvider}.base_url`),
    hasApiKey: hasJevKey,
  });

  const modelProfiles = changes.model_profiles ?? config?.model_profiles;
  const legacyConnection = {
    name: gatewayPreset?.name || t("profileProviderLegacy"),
    protocol: getValue("sdk.provider"),
    base_url: getValue("gateway.base_url"),
    preset: getValue("gateway.preset"),
  };
  const hasConfigChanges = Object.keys(changes).length > 0;
  const hasAppearanceChanges = Object.keys(appearanceDraft).some(
    (key) => appearanceDraft[key] !== appearanceBaseline[key],
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const hasChanges = hasConfigChanges || hasAppearanceChanges;
  const shouldShowField = (field) =>
    !(modelProfiles?.enabled && field.tab === "connection" && field.path === "model.name") &&
    !(field.path === "sandbox.powershell_version" && (!windowsHost || !powerShellVersions)) &&
    !(field.path === "sdk.provider" && lockedGatewayPreset?.protocol) &&
    !(field.path === "gateway.base_url" && lockedGatewayPreset?.baseUrl) &&
    (typeof field.visibleWhen !== "function" || field.visibleWhen({ getValue }));

  const tabHasChanges = (tabId) =>
    (tabId === "appearance" && hasAppearanceChanges) ||
    (tabId === "connection" && (MODEL_CONNECTION_KEYS.some((path) => path in changes)
      || JSON.stringify(modelProfiles?.connections || []) !== JSON.stringify(config?.model_profiles?.connections || []))) ||
    (tabId === "model-assignments" && JSON.stringify(modelProfiles?.assignments || {}) !== JSON.stringify(config?.model_profiles?.assignments || {})) ||
    SETTINGS_FIELDS.some(
      (field) =>
        field.tab === tabId &&
        field.path in changes,
    ) ||
    (tabId === "model" &&
      ("model_profiles" in changes || Object.keys(changes).some((path) => /^model\.(?:fast_)?reasoning_/.test(path))));

  const handleSave = async (routingConfirmed = false) => {
    if (saving) return;
    setSaving(true);
    setSaveError("");
    try {
      let savedConfig = config;
      const pendingChanges = hasConfigChanges && !decisionProviderStatus.ready && getBooleanValue("harness.enabled")
        ? { ...changes, "harness.enabled": false }
        : changes;
      if (("model.fast_enabled" in pendingChanges || "model.fast_name" in pendingChanges)
        && getBooleanValue("model.fast_enabled") && !String(getValue("model.fast_name")).trim()) {
        throw new Error(t("liteModelIdRequired"));
      }
      // Validate the complete draft before saving any other settings.
      const profileDraft = "model_profiles" in pendingChanges
        ? validateModelProfileSettings(prepareModelProfileDraft(pendingChanges.model_profiles))
        : null;
      const savedLegacy = { protocol: config?.sdk?.provider, base_url: config?.gateway?.base_url };
      if (!routingConfirmed && changesActiveProfileDestination(
        config?.model_profiles, profileDraft ?? config?.model_profiles, savedLegacy, legacyConnection,
      )) {
        setConfirmModelRouting(true);
        return;
      }
      const connection = {};
      for (const path of MODEL_CONNECTION_KEYS) {
        if (!(path in pendingChanges)) continue;
        const value = path === "gateway.api_key"
          ? secretSettingWrite(pendingChanges[path])
          : String(pendingChanges[path] ?? "").trim();
        if (value !== undefined) connection[path] = value;
      }
      if (Object.keys(connection).length) {
        if (hasConfiguredSecret(config, "gateway.api_key") && modelConnectionChanged(config, connection)
          && !("gateway.api_key" in connection)) {
          throw new Error(t("gatewayPresetKeyRequired"));
        }
        if (connection["model.name"] === "") throw new Error(t("gatewayPresetModelRequired"));
        validateModelConnection(connection);
        const result = await api.setModelConnection(connection);
        if (result?.config) savedConfig = result.config;
      }
      // Persist new deny rules before enabling unrestricted commands if both changed.
      const entries = Object.entries(pendingChanges);
      const enableAll = entries.findIndex(([key, value]) => key === "policy.no_review_allow_all_commands" && value === true);
      if (enableAll >= 0) entries.push(...entries.splice(enableAll, 1));
      for (const [path, value] of entries) {
        if (MODEL_CONNECTION_KEYS.includes(path) || path === "model_profiles") continue;
        let normalizedValue = value;
        if (path.endsWith("reasoning_enabled")) {
          normalizedValue = value === true || value === "true";
        } else if (path.endsWith("reasoning_auto")) {
          normalizedValue = normalizeReasoningAuto(value);
        } else if (path.endsWith("reasoning_effort")) {
          normalizedValue = normalizeReasoningEffort(value);
        } else {
          const field = fieldsByPath.get(path);
          normalizedValue = isSwitchField(field)
            ? (field.onValue != null
              ? (value === true || value === field.onValue ? field.onValue : field.offValue)
              : value === true || value === "true")
            : field?.control === "number" || field?.control === "percent"
              ? numberFieldValue(field, value)
              : value;
          if (path === "policy.shell_denies") {
            normalizedValue = [...new Set(value.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];
          } else if (path === "policy.allowed_paths") {
            const parsed = typeof normalizedValue === "string" ? JSON.parse(normalizedValue || "[]") : normalizedValue;
            normalizedValue = parsed;
          }
        }
        if (fieldsByPath.get(path)?.type === "password") {
          normalizedValue = secretSettingWrite(value);
          if (normalizedValue === undefined) continue;
        }
        validateWebConfigValue(path, normalizedValue);
        const result = await api.setConfig(path, normalizedValue);
        if (result?.error) throw new Error(result.message || t("settingsSaveFailed"));
        if (result?.config) savedConfig = result.config;
      }
      if (profileDraft) {
        const result = await api.setModelProfiles(profileDraft);
        if (result?.config) savedConfig = result.config;
      }
      if (hasAppearanceChanges) applyAppearance(appearanceDraft);
      if (hasConfigChanges) await onSaved?.(savedConfig);
      setConfig(savedConfig);
      setChanges({});
      onOpenChange(false);
    } catch (err) {
      setSaveError(String(err?.message || t("settingsSaveFailed")));
    } finally {
      setSaving(false);
    }
  };

  const renderControl = (field) => {
    if (isWebConfigReadOnly(field.path)) {
      const raw = field.path === "sandbox.mode" ? sandboxMode : getValue(field.path);
      const sandboxStatusLabel = field.path === "sandbox.mode" && (
        availability?.hostFallback ? t("sandboxHostFallbackMode")
          : availability?.confineAvailable === false && sandboxMode !== "danger-full-access" ? t("sandboxUnavailableMode") : ""
      );
      const label = sandboxStatusLabel
        || field.valueLabels?.[raw]
        || (field.control === "switch" ? t(getBooleanValue(field.path) ? "enabled" : "disabled") : null)
        || getSettingsOptions(field.optionsKey).find(option => option.value === raw)?.label
        || String(raw ?? "");
      return <div className="text-sm text-(--text-muted)">
        <div>{label}</div>
        <p className="mt-1 text-xs">{t("settingsReadOnlyCli")}</p>
        {field.cliExample ? <code className="mt-1 block break-all text-xs">{field.cliExample}</code> : null}
      </div>;
    }
    const disabled = saving || (isTaskDecisionField(field) && !decisionProviderStatus.ready);
    if (field.type === "password") return <SettingsSecretField
      key={`${field.path}-${open}`} id={field.path} configured={hasConfiguredSecret(config, field.path)}
      draft={changes[field.path]} disabled={disabled} onChange={value => handleChange(field.path, value)} />;
    const value =
      field.path === "shell.default" && usesWindowsHostShell({ availability })
        ? "powershell"
        : getValue(field.path);
    const idPrefix = field.path.replace(/\./g, "-");

    if (field.control === "switch") {
      return (
        <div className="flex justify-end">
          <Switch
            id={field.path}
            checked={field.path === "harness.enabled" && !decisionProviderStatus.ready ? false : getBooleanValue(field.path)}
            disabled={disabled}
            onCheckedChange={(checked) => handleChange(field.path, checked)}
          />
        </div>
      );
    }

    if (field.control === "segmented") {
      return (
        <SettingsSegmentedControl
          idPrefix={idPrefix}
          value={value}
          options={getSettingsOptions(field.optionsKey)}
          onValueChange={(next) => handleChange(field.path, next)}
        />
      );
    }

    if (field.control === "select") {
      return (
        <Select value={value} disabled={disabled} onValueChange={(next) => handleChange(field.path, next)}>
          <SelectTrigger id={field.path} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {getSettingsOptions(field.optionsKey).map((option) => (
                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      );
    }

    if (field.control === "choiceList") {
      const options = getSettingsOptions(field.optionsKey, { sandboxMode, availability, powerShellVersions });
      if (field.path === "sandbox.powershell_version" && options.length < 2) {
        return <p className="text-sm text-(--text-muted)">{options[0]?.label || t("sandboxPowerShellNone")}</p>;
      }
      return (
        <SettingsChoiceList
          idPrefix={idPrefix}
          value={value}
          options={options}
          disabled={disabled}
          onValueChange={(next) => {
            if (field.warning && next === "external_authority") {
              setPendingWarning({ path: field.path, value: next, title: field.label, description: field.warning });
              return;
            }
            handleChange(field.path, next);
          }}
        />
      );
    }

    if (field.control === "providerCards") {
      return (
        <SettingsProviderCards
          idPrefix={idPrefix}
          value={value}
          options={getSettingsOptions(field.optionsKey)}
          disabled={disabled || (field.path === "sdk.provider" && Boolean(lockedGatewayPreset))}
          onValueChange={(next) => handleChange(field.path, next)}
        />
      );
    }

    if (field.control === "percent") {
      return (
        <SettingsPercentField
          id={field.path}
          value={value}
          min={field.min}
          max={field.max}
          placeholder={field.placeholder}
          disabled={disabled}
          onChange={(next) => handleChange(field.path, next)}
        />
      );
    }

    if (field.path === "policy.allowed_paths") {
      return <StringListField id={field.path} label={field.label} value={value}
        onChange={next => handleChange(field.path, next)} disabled={disabled} />;
    }

    if (field.control === "textarea") {
      return (
        <Textarea
          id={field.path}
          value={value}
          onChange={(e) => handleChange(field.path, e.target.value)}
          placeholder={field.placeholder || ""}
          rows={3}
          disabled={disabled}
          className="font-mono text-[12px]"
        />
      );
    }

    const hasModelChoices = Boolean(gatewayPreset?.models?.length
      && ["model.name", "model.fast_name"].includes(field.path));
    if (hasModelChoices) {
      return (
        <GatewayModelField
          id={field.path}
          value={value}
          models={gatewayPreset.models}
          placeholder={field.placeholder || ""}
          disabled={disabled}
          onChange={(next) => handleChange(field.path, next)}
        />
      );
    }
    return (
      <Input
        id={field.path}
        type={field.type ?? (field.control === "number" ? "number" : "text")}
        value={value}
        min={field.min}
        max={field.max}
        step={field.step}
        disabled={disabled}
        readOnly={field.path === "gateway.base_url" && Boolean(lockedGatewayPreset)}
        onChange={(e) => handleChange(field.path, e.target.value)}
        placeholder={field.type === "password" ? "Enter a new key to replace the stored key" : field.placeholder || ""}
      />
    );
  };

  const renderTabContent = (tabId) => {
    if (tabId === "appearance") {
      return <SettingsAppearance value={appearanceDraft} onChange={setAppearanceDraft} disabled={saving} />;
    }
    if (tabId === "storage") {
      return <SettingsStorage active={activeTab === "storage"} />;
    }
    const fields = SETTINGS_FIELDS.filter(
      (field) => field.tab === tabId && shouldShowField(field),
    );

    const renderField = (field) => (
      <SettingsField
        key={field.path}
        id={field.path}
        label={field.label}
        help={field.showHelpInline ? undefined : field.help}
        description={(() => {
          if (field.showHelpInline) return field.help;
          if (field.path === "gateway.base_url" && lockedGatewayPreset) return t("gatewayPresetLocked");
          if (field.path === "gateway.api_key" && hasConfiguredSecret(config, field.path) && modelConnectionChanged(config, changes)) {
            return t("gatewayPresetKeyRequired");
          }
          if (field.path === "shell.default") return sandboxFieldNote(sandboxMode, availability) || undefined;
          if (field.path !== "sandbox.mode") return undefined;
          if (availability?.confineAvailable === false && sandboxMode !== "danger-full-access") {
            return t("sandboxModeUnavailableDesc");
          }
          if (availability?.backend === "os") return sandboxFieldNote(sandboxMode, availability) || undefined;
          return undefined;
        })()}
        inline={field.control === "switch"}
        className={isTaskDecisionField(field) && !decisionProviderStatus.ready ? "opacity-60" : undefined}
      >
        {renderControl(field)}
      </SettingsField>
    );

    if (tabId === "decision") {
      return (
        <div className="flex flex-col gap-8">
          <SettingsSection title={t("commandDecisionSection")} description={t("commandDecisionSectionHelp")}>
            {fields.filter((field) => !isTaskDecisionField(field)).map(renderField)}
          </SettingsSection>
          {TASK_DECISION_ASSISTANT_AVAILABLE && <SettingsSection title={t("harness")} description={t("taskDecisionSectionHelp")}>
            {!decisionProviderStatus.ready && (
              <Alert>
                <AlertTitle>{t("harnessProviderNotReady")}</AlertTitle>
                <AlertDescription>{t(`harnessProvider_${decisionProviderStatus.reason}`)}</AlertDescription>
              </Alert>
            )}
            {fields.filter(isTaskDecisionField).map(renderField)}
          </SettingsSection>}
        </div>
      );
    }

    const modelProfileProps = {
      value: modelProfiles,
      onChange: (value) => handleChange("model_profiles", value),
      disabled: saving || !config,
      dirty: hasConfigChanges,
      legacyConnection,
      onOpenProviders: () => setActiveTab("connection"),
      onTestProfile: api.testSavedConnection,
    };
    if (tabId === "model-assignments") return <SettingsModelProfiles {...modelProfileProps} assignmentsOnly />;
    if (tabId === "model") {
      const renderReasoning = (prefix) => (
        <SettingsField id={`${prefix}reasoning`} label={t("reasoningControls")}>
          <ReasoningControlsPanel
            idPrefix={`settings-${prefix}reasoning`}
            enabled={getValue(`${prefix}reasoning_enabled`)}
            auto={getValue(`${prefix}reasoning_auto`)}
            effort={getValue(`${prefix}reasoning_effort`)}
            onEnabledChange={(value) => handleChange(`${prefix}reasoning_enabled`, value)}
            onAutoChange={(value) => handleChange(`${prefix}reasoning_auto`, value)}
            onEffortChange={(value) => handleChange(`${prefix}reasoning_effort`, value)}
            disabled={saving || !config}
            showHelp
          />
        </SettingsField>
      );
      return (
        <div className="flex flex-col gap-8">
          <SettingsModelProfiles {...modelProfileProps} />
          {!modelProfiles?.enabled && <>
          <SettingsSection title={t("mainModelSettings")}>
            {fields.filter(({ path }) => !path.startsWith("model.fast_") && path !== "model.reasoning_send_disabled").map(renderField)}
            {renderReasoning("model.")}
            {fields.filter(({ path }) => path === "model.reasoning_send_disabled").map(renderField)}
          </SettingsSection>
          <SettingsSection title={t("liteModelSettings")}>
            {fields.filter(({ path }) => path.startsWith("model.fast_") && path !== "model.fast_reasoning_send_disabled").map(renderField)}
            {getBooleanValue("model.fast_enabled") && renderReasoning("model.fast_")}
            {fields.filter(({ path }) => path === "model.fast_reasoning_send_disabled").map(renderField)}
          </SettingsSection>
          </>}
        </div>
      );
    }

    if (tabId === "connection") return (
      <div className="flex flex-col gap-6">
        <SettingsProfileConnections value={modelProfiles} disabled={saving || !config}
          onChange={(next) => handleChange("model_profiles", next)} />
        <div className="border-t border-(--border-default) pt-3">
          <ModelProviderSummary preset={gatewayPreset} baseUrl={getValue("gateway.base_url")}
            protocol={getValue("sdk.provider")} disabled={saving || !config}
            title={t("profileProviderLegacy")} onManage={() => {
              const details = document.getElementById("legacy-model-connection");
              if (details) { details.open = !details.open; if (details.open) details.scrollIntoView({ block: "nearest" }); }
            }} />
          <details id="legacy-model-connection" open={tabHasChanges("connection") || undefined} className="mt-3 text-sm">
            <summary className="mb-3 flex cursor-pointer list-none items-center justify-between text-(--text-secondary)">
              {t("profileProviderLegacy")}<CaretDown size={14} />
            </summary>
            <SettingsSection>
              <SettingsField id="model-gateway-preset" label={t("gatewayPreset")} help={t("gatewayPresetHelp")}>
                <GatewayPresetField id="model-gateway-preset" value={lockedGatewayPreset} disabled={saving || !config} onSelect={setGatewayPreset} />
              </SettingsField>
              {fields.filter(field => !advanced(field)).map(renderField)}
              <ConnectionCheck changed={MODEL_CONNECTION_KEYS.some((key) => key in changes)} />
              <details className="text-sm">
                <summary className="flex cursor-pointer list-none items-center justify-between border-t border-(--border-default) py-3 text-(--text-secondary)">
                  {t("advancedConnection")}<CaretDown size={14} />
                </summary>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">{fields.filter(advanced).map(renderField)}</div>
              </details>
            </SettingsSection>
          </details>
        </div>
      </div>
    );

    return (
      <SettingsSection>
        {fields.map(renderField)}
        {tabId === "shell" && <WindowsSandboxSetup availability={availability} disabled={saving} />}
        {tabId === "policy" && sessionId && (
          <SettingsExternalPaths key={sessionId} sessionId={sessionId} active={activeTab === "policy"} />
        )}

      </SettingsSection>
    );
  };

  const needle = search.trim().toLowerCase();
  const matches = SETTINGS_TABS.filter(tab => {
    const labels = [t(tab.labelKey), ...SETTINGS_FIELDS.filter(field => field.tab === tab.id)
      .flatMap(field => [field.label, field.path])];
    if (tab.id === "model") labels.push(t("reasoningControls"), t("liteModelSettings"), t("modelProfilesTitle"), t("profileAssignments"));
    if (tab.id === "connection") labels.push(t("gatewayPreset"), t("gateway"));
    return labels.join(" ").toLowerCase().includes(needle);
  });

  const sections = (
    <div className="settings-sections">
      {group.ids.length > 1 ? group.ids.map(id => (
        <button key={id} type="button" aria-pressed={id === activeTab}
          onClick={() => setActiveTab(id)}>
          {t(settingsTab(id).labelKey)}
          {tabHasChanges(id) && <span aria-label={t("settingsUnsavedChanges")}>•</span>}
        </button>
      )) : <span className="hidden sm:block">{t(group.labelKey)}</span>}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (!next && saving) return;
      if (!next && hasChanges) setConfirmDiscard(true);
      else onOpenChange(next);
    }}>
      <DialogContent className={`${resourceDialogClass} config-library`}>
        <DialogHeader className="settings-heading">
          <div className="settings-heading-row">
            <DialogTitle>{t("settingsTitle")}</DialogTitle>
            {!compactLayout && sections}
            <Popover open={searchOpen} onOpenChange={next => {
              setSearchOpen(next);
              if (!next) setSearch("");
            }}>
              <PopoverTrigger asChild>
                <button type="button" className="settings-search-trigger" aria-label={t("searchSettingFields")} title={t("searchSettingFields")}>
                  <MagnifyingGlass size={16} />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72 max-w-[calc(100vw-2rem)] p-2">
                <Input type="search" value={search} onChange={e => setSearch(e.target.value)}
                  aria-label={t("searchSettingFields")} placeholder={t("searchSettingFields")} />
                <div className="mt-1 max-h-[40dvh] overflow-y-auto">
                  {!matches.length && <p role="status" className="p-3 text-sm text-(--text-muted)">{t("noMatches")}</p>}
                  {matches.map(tab => (
                    <button key={tab.id} type="button"
                      className="block w-full rounded-(--radius-control) px-3 py-2 text-left text-sm hover:bg-(--bg-hover) focus-visible:bg-(--bg-hover)"
                      onClick={() => {
                        setActiveTab(tab.id);
                        setSearchOpen(false);
                        setSearch("");
                      }}>{t(tab.labelKey)}</button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </DialogHeader>

        {status?.setupRequired && activeTab !== "appearance" && (
          <div className="px-6 pb-2">
            <Alert>
              <AlertTitle>{t("configRequiredTitle")}</AlertTitle>
              <AlertDescription>{t("configRequiredDesc")}</AlertDescription>
            </Alert>
          </div>
        )}

        <Tabs
          value={group.ids[0]}
          onValueChange={setActiveTab}
          orientation={compactLayout ? "horizontal" : "vertical"}
          className="codemini-settings-layout resource-body"
        >
          <TabsList
            variant="line"
            className="settings-nav-tabs resource-nav group-data-[orientation=vertical]/tabs:h-auto shrink-0 items-stretch justify-start bg-transparent"
          >
            {groups.map(tab => {
              const Icon = groupIcons[tab.ids[0]];
              return (
                <TabsTrigger
                  key={tab.ids[0]}
                  value={tab.ids[0]}
                  className="settings-nav-trigger h-[40px] justify-start px-2.5 text-[13px] data-[state=active]:font-medium"
                >
                  <Icon size={15} className="shrink-0" aria-hidden="true" />
                  <span className="min-w-0 truncate">{t(tab.labelKey)}</span>
                  {tab.ids.some(tabHasChanges) && (
                    <span
                      className="ml-auto size-1.5 shrink-0 rounded-full bg-[var(--input-shell-accent)]"
                      aria-label={t("settingsUnsavedChanges")}
                    />
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
          {compactLayout && group.ids.length > 1 && sections}

          <div key={activeTab} className="codemini-settings-body min-h-0 min-w-0 flex-1 overflow-y-auto scroll-smooth px-0.5">
            <TabsContent value={group.ids[0]} className="mt-0 focus-visible:outline-none">
              {configLoading && activeTab !== "appearance" ? (
                <div className="flex items-center justify-center py-16"><Spinner /></div>
              ) : renderTabContent(activeTab)}
            </TabsContent>
          </div>
        </Tabs>

        {saveError ? <p role="alert" className="px-6 py-2 text-sm text-(--accent-red)">{saveError}</p> : null}
        <DialogFooter className="resource-footer shrink-0">
          {hasChanges && (
            <span className="mr-auto text-[12px] text-(--text-muted)">
              {t("settingsUnsavedChanges")}
            </span>
          )}
          <Button onClick={() => handleSave()} disabled={!hasChanges || saving}>
            {t("saveChanges")}
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmDialog
        open={confirmDiscard}
        title={t("discardSettings")}
        cancelLabel={t("keepEditing")}
        confirmLabel={t("discard")}
        onOpenChange={setConfirmDiscard}
        onConfirm={() => {
          setConfirmDiscard(false);
          onOpenChange(false);
        }}
      />
      <ConfirmDialog open={confirmModelRouting} title={t("profileRouteConfirmTitle")}
        description={t("profileRouteConfirmHelp")} cancelLabel={t("cancel")} confirmLabel={t("saveChanges")} confirmVariant="default"
        onOpenChange={setConfirmModelRouting}
        onConfirm={() => { setConfirmModelRouting(false); void handleSave(true); }}
      />
      <ConfirmDialog
        open={!!pendingWarning}
        title={pendingWarning?.title}
        description={pendingWarning?.description}
        confirmLabel={t("enable")}
        confirmVariant="default"
        onOpenChange={(nextOpen) => !nextOpen && setPendingWarning(null)}
        onConfirm={() => {
          if (!pendingWarning) return;
          handleChange(pendingWarning.path, pendingWarning.value);
          setPendingWarning(null);
        }}
      />
    </Dialog>
  );
}
