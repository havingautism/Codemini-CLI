import { useState } from "react";
import { CaretLeft } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsField } from "@/components/settings/SettingsField.jsx";
import { SettingsSection } from "@/components/settings/SettingsSection.jsx";
import { SettingsSecretField } from "@/components/settings/SettingsSecretField.jsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { findGatewayPreset, GatewayPresetField, GatewayProviderPicker, ProviderLogo } from "@/components/settings/GatewayPresetField.jsx";
import { t } from "../../../i18n/index.js";

export function SettingsProfileConnections({ value, onChange, disabled }) {
  const [editing, setEditing] = useState("");
  const [custom, setCustom] = useState(false);
  const [protocolConflict, setProtocolConflict] = useState("");
  const connections = value?.connections || [];
  const target = connections.find((c) => c.id === editing);
  const affected = (id) => (value?.profiles || []).filter((p) => p.connection_id === id);
  const usageLabel = (count) => t(count === 1 ? "profileProviderUseOne" : "profileProviderUseCount").replace("{n}", String(count));
  const replace = (connections) => onChange({ ...value, connections });
  const edit = (patch) => {
    if (patch.protocol && patch.protocol !== target.protocol) {
      const conflicts = affected(target.id).filter((p) => p.reasoning_parameter?.trim());
      if (patch.protocol === "anthropic" && conflicts.length) {
        setProtocolConflict(conflicts.map((p) => p.name).join(" · "));
        return;
      }
    }
    setProtocolConflict("");
    const changedDestination = (patch.base_url !== undefined && patch.base_url !== target.base_url)
      || (patch.protocol !== undefined && patch.protocol !== target.protocol);
    if (patch.base_url !== undefined && patch.protocol !== undefined) setCustom(false);
    replace(connections.map((item) => item.id === editing
      ? { ...item, ...patch, ...(changedDestination ? { api_key: undefined } : {}) }
      : item));
  };
  const preset = target && !custom && findGatewayPreset("", target.protocol, target.base_url);

  function add(provider) {
    let suffix = 1;
    while (connections.some((c) => c.id === `provider-${suffix}`)) suffix += 1;
    const id = `provider-${suffix}`;
    replace([...connections, {
      id, name: provider?.name || "", protocol: provider?.protocol || "openai-compatible", base_url: provider?.baseUrl || "",
    }]);
    setProtocolConflict("");
    setCustom(!provider);
    setEditing(id);
  }

  if (target) {
    const used = affected(target.id);
    return <SettingsSection title={t("profileProviderEdit")} description={t("profileEditorDraft")}>
      <div className="flex justify-between gap-2">
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t("profileProviderBack")} onClick={() => setEditing("")}><CaretLeft size={16} /></Button>
        <Button type="button" variant="ghost" size="sm" disabled={disabled || used.length > 0} onClick={() => {
          replace(connections.filter((c) => c.id !== editing));
          setEditing("");
        }}>{t("profileProviderRemove")}</Button>
      </div>
      <SettingsField id="profile-provider-preset" label={t("gatewayPreset")}>
        <GatewayPresetField id="profile-provider-preset" value={preset} disabled={disabled}
          onSelect={(next) => {
            setProtocolConflict("");
            if (!next) { setCustom(true); return; }
            edit({
              base_url: next.baseUrl,
              protocol: next.protocol,
              name: !target.name || target.name === preset?.name ? next.name : target.name,
            });
          }} />
      </SettingsField>
      <SettingsField id="profile-provider-name" label={t("profileProviderName")}>
        <Input id="profile-provider-name" value={target.name} disabled={disabled} onChange={(e) => edit({ name: e.target.value })} />
      </SettingsField>
      <SettingsField id="profile-provider-url" label={t("profileProviderUrl")}>
        <Input id="profile-provider-url" type="url" spellCheck={false} value={target.base_url} disabled={disabled || Boolean(preset)}
          placeholder="https://gateway.example/v1" onChange={(e) => edit({ base_url: e.target.value })} />
      </SettingsField>
      {!preset && <SettingsField id="profile-provider-protocol" label={t("providerProtocol")}>
        <Select value={target.protocol} disabled={disabled} onValueChange={(protocol) => edit({ protocol })}>
          <SelectTrigger id="profile-provider-protocol" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="openai-compatible">{t("providerOpenaiCompatible")}</SelectItem>
            <SelectItem value="anthropic">{t("providerAnthropic")}</SelectItem>
          </SelectContent>
        </Select>
      </SettingsField>}
      {protocolConflict && <p role="alert" className="text-xs text-(--accent-red)">
        {t("providerReasoningConflict").replace("{names}", protocolConflict)}
      </p>}
      <SettingsField id="profile-provider-key" label={t("profileProviderKey")}>
        <SettingsSecretField id="profile-provider-key" configured={target.hasApiKey === true}
          draft={target.api_key} disabled={disabled} onChange={(api_key) => edit({ api_key })} />
      </SettingsField>
      {used.length > 0 && <p className="text-xs text-(--text-muted)">
        {t("profileProviderUsedBy")}: {used.map((profile) => profile.name || profile.model).join(" · ")}
      </p>}
    </SettingsSection>;
  }

  return <SettingsSection title={t("profileProviderAddTitle")} description={t("profileProviderAddHelp")}>
    <div>
      <GatewayProviderPicker title={t("profileProviderAdd")} disabled={disabled || !value} onSelect={add}>
        <Button type="button" variant="outline" size="sm" disabled={disabled || !value}>{t("profileProviderAdd")}</Button>
      </GatewayProviderPicker>
    </div>
    {connections.length > 0 && <div className="divide-y divide-(--border-default) rounded-lg border border-(--border-default)">
      {connections.map((connection) => (
        <div key={connection.id} className="flex items-start justify-between gap-3 p-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <ProviderLogo connection={connection} className="mt-0.5" />
            <div className="min-w-0">
              <div className="break-words text-[13px] font-medium">{connection.name || t("profileProviderName")}</div>
              <div className="break-all text-xs text-(--text-muted)">{connection.base_url || t("profileProviderUrl")}</div>
              <div className="mt-1 text-xs text-(--text-muted)">{usageLabel(affected(connection.id).length)}</div>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={disabled}
            onClick={() => { setProtocolConflict(""); setCustom(false); setEditing(connection.id); }}>{t("profileProviderEdit")}</Button>
        </div>
      ))}
    </div>}
  </SettingsSection>;
}
