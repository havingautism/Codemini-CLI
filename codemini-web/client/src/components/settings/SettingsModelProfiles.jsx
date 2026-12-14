import { useState } from "react";
import { CaretDown } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ReasoningEffortStepper } from "@/components/ReasoningControls.jsx";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingsField } from "@/components/settings/SettingsField.jsx";
import { findGatewayPreset, GatewayModelField } from "@/components/settings/GatewayPresetField.jsx";
import { SettingsSection } from "@/components/settings/SettingsSection.jsx";
import { SettingsSegmentedControl } from "@/components/settings/SettingsSegmentedControl.jsx";
import { t } from "../../../i18n/index.js";

const INHERIT = "__inherit__";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const BASIC = ["main", "subagent", "background"];
const ADVANCED = ["review", "title", "compact"];
const purposeLabel = (key) => t(`modelProfilePurpose_${key}`);
const reasoningLabel = (reasoning) => reasoning === "auto" ? t("profileReasoningDefault")
  : reasoning === "off" ? t("profileReasoningOff") : t(reasoning === "xhigh" ? "reasoningEffortXHigh" : `reasoningEffort${reasoning[0].toUpperCase()}${reasoning.slice(1)}`);

export function SettingsModelProfiles({ value, onChange, disabled, dirty, legacyConnection, onTestProfile, assignmentsOnly = false, onOpenProviders }) {
  const [editing, setEditing] = useState("");
  const [test, setTest] = useState(null);
  const profiles = value?.profiles || [];
  const assignments = value?.assignments || {};
  const profile = profiles.find((item) => item.id === editing);
  const connections = [{ id: "legacy", ...legacyConnection }, ...(value?.connections || [])];
  const profileConnection = (item) => connections.find((c) => c.id === (item?.connection_id || "legacy"));
  const connection = profileConnection(profile);
  const suggestions = findGatewayPreset(connection?.preset, connection?.protocol, connection?.base_url)?.models;
  const providerLabel = (item) => profileConnection(item)?.name || t("modelProviderNotConfigured");
  const editProfile = (change) => {
    setTest(null);
    onChange({ ...value, profiles: profiles.map((item) => item.id === editing ? { ...item, ...change } : item) });
  };
  const removeProfile = (id) => {
    if (Object.values(assignments).includes(id)) return;
    if (editing === id) setEditing("");
    onChange({ ...value, profiles: profiles.filter((item) => item.id !== id) });
  };
  const add = () => {
    let suffix = 1;
    while (profiles.some((p) => p.id === `profile-${suffix}`)) suffix += 1;
    const id = `profile-${suffix}`;
    onChange({
      ...value,
      profiles: [...profiles, { id, name: "", model: "", reasoning: "auto", connection_id: "legacy" }],
      assignments: assignments.main ? assignments : { ...assignments, main: id },
    });
    setEditing(id);
    setTest(null);
  };

  const renderPurpose = (key) => {
    const id = `settings-model-purpose-${key}`;
    const fallback = key === "subagent" || key === "background" ? t("profileFollowMain") : t("profileFollowBackground");
    return (
      <SettingsField key={key} id={id} label={purposeLabel(key)} description={t(`modelProfilePurposeHelp_${key}`)}
        className="sm:grid sm:grid-cols-[1fr_minmax(180px,0.9fr)] sm:items-start sm:gap-4">
        <Select value={assignments[key] || (key === "main" ? undefined : INHERIT)} disabled={disabled || !profiles.length}
          onValueChange={(next) => onChange({ ...value, assignments: { ...assignments, [key]: next === INHERIT ? "" : next } })}>
          <SelectTrigger id={id} className="h-auto min-h-8 w-full text-left *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:line-clamp-none">
            <SelectValue placeholder={t("profileSelect")} />
          </SelectTrigger>
          <SelectContent>
            {key !== "main" && <SelectItem value={INHERIT}>{fallback}</SelectItem>}
            {profiles.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
                  <span className="block font-medium">{p.name || p.model || t("profileUnnamed")}</span>
                  <span className="block text-xs text-(--text-muted)">{providerLabel(p)} · {p.model || t("profileNoModel")}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsField>
    );
  };
  const profileId = (field) => `settings-profile-${field}`;
  const optionalNumber = (key, label, multiplier = 1) => (
    <SettingsField key={key} id={profileId(key)} label={t(label)}>
      <Input id={profileId(key)} type="number" min="1" step="1" disabled={disabled}
        value={profile[key] == null || profile[key] === "" ? "" : Number(profile[key]) / multiplier}
        placeholder={t("profileUseDefault")}
        onChange={(event) => editProfile({ [key]: event.target.value === "" ? null : Number(event.target.value) * multiplier })} />
    </SettingsField>
  );

  if (assignmentsOnly) {
    if (!value?.enabled) return <SettingsSection title={t("profileAssignments")}>
      <p className="text-xs text-(--text-muted)">{t("profileEnableFirst")}</p>
    </SettingsSection>;
    return <div className="flex flex-col gap-5">
      <SettingsSection title={t("profileAssignments")} description={t("profileAssignmentProviderHelp")}>
        {BASIC.map(renderPurpose)}
      </SettingsSection>
      <details className="border-t border-(--border-default) pt-3">
        <summary className="flex cursor-pointer list-none items-center justify-between text-[13px] font-medium text-(--text-secondary)">
          {t("profileAdvancedAssignments")}<CaretDown size={14} />
        </summary>
        <div className="mt-4"><SettingsSection>{ADVANCED.map(renderPurpose)}</SettingsSection></div>
      </details>
    </div>;
  }

  return (
    <div className="flex flex-col gap-5">
      <SettingsSection>
        <SettingsField id="settings-model-profiles-enabled" label={t("modelProfilesEnabled")} description={t("modelProfilesHelp")} inline>
          <Switch id="settings-model-profiles-enabled" checked={Boolean(value?.enabled)} disabled={disabled || !value}
            onCheckedChange={(enabled) => onChange({ ...value, enabled })} />
        </SettingsField>
      </SettingsSection>
      {value?.enabled && (
        <>
              {!profile && <><div className="flex items-center justify-between gap-2">
                <span className="text-xs text-(--text-muted)">{t("profileSharedConnection")}</span>
                <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={add}>{t("profileAdd")}</Button>
              </div>
              {profiles.length > 0 && <div className="divide-y divide-(--border-default) rounded-lg border border-(--border-default)">
                {profiles.map((p) => {
                  const used = Object.keys(assignments).filter((key) => assignments[key] === p.id).map(purposeLabel);
                  return <div key={p.id} className="flex items-start justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <div className="break-words text-[13px] font-medium">{p.name || t("profileUnnamed")}</div>
                      <div className="break-all text-xs text-(--text-muted)">{providerLabel(p)} · {p.model || t("profileNoModel")} · {reasoningLabel(p.reasoning || "auto")}</div>
                      {used.length > 0 && <div className="mt-1 text-xs text-(--text-muted)">{used.join(" · ")}</div>}
                    </div>
                    <Button type="button" variant="outline" size="sm" aria-expanded={editing === p.id}
                      disabled={disabled} onClick={() => { setEditing(editing === p.id ? "" : p.id); setTest(null); }}>{t("profileEdit")}</Button>
                  </div>;
                })}
              </div>}
              </>}
              {profile && (
                <>
                <Button type="button" className="self-start" variant="ghost" size="sm"
                  onClick={() => { setEditing(""); setTest(null); }}>{t("profileBackToModels")}</Button>
                <SettingsSection className="rounded-lg border border-(--border-default) bg-(--bg-subtle) p-3 sm:p-4"
                  title={t("profileEditorTitle")} description={t("profileEditorDraft")}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <SettingsField id={profileId("name")} label={t("profileName")}>
                      <Input id={profileId("name")} disabled={disabled} value={profile.name} onChange={(event) => editProfile({ name: event.target.value })} />
                    </SettingsField>
                    <SettingsField id={profileId("connection")} label={t("profileProviderConnection")}>
                      <Select value={profile.connection_id || "legacy"} disabled={disabled}
                        onValueChange={(connection_id) => editProfile({ connection_id, model: "" })}>
                        <SelectTrigger id={profileId("connection")} className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>{connections.map((item) => <SelectItem key={item.id} value={item.id}>
                          {item.name || t("modelProviderNotConfigured")}
                        </SelectItem>)}</SelectContent>
                      </Select>
                    </SettingsField>
                    <SettingsField id={profileId("model")} label={t("profileModelId")} className="sm:col-span-2">
                      {suggestions?.length ? (
                        <GatewayModelField id={profileId("model")} disabled={disabled} value={profile.model} models={suggestions}
                          placeholder={t("profileModelId")} onChange={(model) => editProfile({ model })} />
                      ) : (
                        <Input id={profileId("model")} disabled={disabled} value={profile.model} onChange={(event) => editProfile({ model: event.target.value })} />
                      )}
                    </SettingsField>
                  </div>
                  <SettingsField label={t("profileReasoning")} description={t("profileReasoningHelp")}>
                    <SettingsSegmentedControl label={t("profileReasoning")} idPrefix="profile-settings-reasoning" disabled={disabled}
                      value={EFFORTS.includes(profile.reasoning) ? "effort" : profile.reasoning || "auto"}
                      onValueChange={(mode) => editProfile({ reasoning: mode === "effort" ? "medium" : mode })}
                      options={[{ value: "auto", label: t("profileReasoningDefault") }, { value: "effort", label: t("profileReasoningExplicit") }, { value: "off", label: t("profileReasoningOff") }]} />
                  </SettingsField>
                  {EFFORTS.includes(profile.reasoning) && (
                    <SettingsField label={t("reasoningEffort")}>
                      <ReasoningEffortStepper idPrefix={profileId("effort")} value={profile.reasoning}
                        disabled={disabled} onChange={(reasoning) => editProfile({ reasoning })} />
                    </SettingsField>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    {optionalNumber("timeout_ms", "profileTimeout", 1000)}
                  </div>
                  <details>
                    <summary className="cursor-pointer text-[13px] text-(--text-secondary)">{t("profileAdvancedModel")}</summary>
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      {optionalNumber("max_context_tokens", "maxContextTokens")}
                      {optionalNumber("max_output_tokens", "maxOutputTokens")}
                      <SettingsField id={profileId("vision")} label={t("multimodalModel")} inline>
                        <Switch id={profileId("vision")} disabled={disabled} checked={profile.vision !== false}
                          onCheckedChange={(vision) => editProfile({ vision })} />
                      </SettingsField>
                    </div>
                  </details>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onOpenProviders}>
                      {t("modelProviderManage")}
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={disabled || dirty || test?.pending}
                      onClick={async () => {
                        const id = profile.id;
                        setTest({ id, pending: true });
                        try { setTest({ id, ok: Boolean((await onTestProfile(id))?.ok) }); }
                        catch { setTest({ id, ok: false }); }
                      }}>{t(test?.pending ? "checkingModel" : "checkSavedModel")}</Button>
                    <Button type="button" variant="ghost" size="sm" disabled={disabled || Object.values(assignments).includes(profile.id)}
                      onClick={() => removeProfile(profile.id)}>{t("profileRemove")}</Button>
                  </div>
                  <span role="status" className="text-xs text-(--text-muted)">
                    {dirty ? t("saveBeforeTest") : test?.id === profile.id && !test.pending ? t(test.ok ? "modelConnected" : "modelCheckFailed") : ""}
                  </span>
                  {Object.values(assignments).includes(profile.id) && <span className="text-xs text-(--text-muted)">{t("profileAssignedCannotRemove")}</span>}
                </SettingsSection>
                </>
              )}
        </>
      )}
    </div>
  );
}
