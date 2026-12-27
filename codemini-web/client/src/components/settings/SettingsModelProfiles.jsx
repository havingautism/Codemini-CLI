import { useState } from "react";
import { normalizeReasoningParameter } from "@core/provider/reasoning-effort.js";
import { CaretDown, CaretLeft, CaretRight } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ReasoningEffortStepper } from "@/components/ReasoningControls.jsx";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingsField } from "@/components/settings/SettingsField.jsx";
import { SettingsNumberPresets } from "@/components/settings/SettingsNumberPresets.jsx";
import { CONTEXT_TOKEN_PRESETS, OUTPUT_TOKEN_PRESETS } from "@/lib/settings-number-presets.js";
import { findGatewayPreset, GatewayModelField, GatewayProviderPicker, ProviderLogo } from "@/components/settings/GatewayPresetField.jsx";
import { SettingsSection } from "@/components/settings/SettingsSection.jsx";
import { SettingsSegmentedControl } from "@/components/settings/SettingsSegmentedControl.jsx";
import { ConfirmDialog } from "@/components/ConfirmDialog.jsx";
import { t } from "../../../i18n/index.js";

const INHERIT = "__inherit__";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const BASIC = ["main", "subagent", "background"];
const ADVANCED = ["review", "title", "compact"];
const purposeLabel = (key) => t(`modelProfilePurpose_${key}`);
const isThinkingToggle = (parameter) => ["enable_thinking", "chat_template_kwargs.enable_thinking", "thinking.type"].includes(parameter);
const reasoningLabel = (reasoning, parameter) => reasoning === "auto" ? t("profileReasoningDefault")
  : reasoning === "off" ? t("profileReasoningOff") : isThinkingToggle(parameter) ? t("profileReasoningOn") : t(reasoning === "xhigh" ? "reasoningEffortXHigh" : `reasoningEffort${reasoning[0].toUpperCase()}${reasoning.slice(1)}`);

function profileSnapshot(profile) {
  const numberOrNull = (value) => value == null || value === "" ? null : Number(value);
  return JSON.stringify({
    name: String(profile?.name || "").trim(),
    model: String(profile?.model || "").trim(),
    reasoning: profile?.reasoning || "auto",
    reasoning_send_disabled: profile?.reasoning_send_disabled !== false,
    reasoning_parameter: profile?.reasoning_parameter?.trim() || "",
    connection_id: profile?.connection_id || "",
    timeout_ms: numberOrNull(profile?.timeout_ms),
    max_retries: numberOrNull(profile?.max_retries),
    max_context_tokens: numberOrNull(profile?.max_context_tokens),
    max_output_tokens: numberOrNull(profile?.max_output_tokens),
    vision: profile?.vision !== false,
  });
}

export function SettingsModelProfiles({ value, onChange, disabled, dirty, onTestProfile, assignmentsOnly = false, onOpenProviders }) {
  const [draft, setDraft] = useState(null);
  const [parameterSource, setParameterSource] = useState("provider");
  const [baseline, setBaseline] = useState("");
  const [mode, setMode] = useState("");
  const [test, setTest] = useState(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const profiles = value?.profiles || [];
  const assignments = value?.assignments || {};
  const creating = mode === "create";
  const profile = draft;
  const connections = value?.connections || [];
  const profileConnection = (item) => connections.find((c) => c.id === item?.connection_id);
  const connection = profileConnection(profile);
  const customParameter = parameterSource === "custom";
  const parameter = customParameter ? profile?.reasoning_parameter?.trim() || "" : "";
  const supportsParameter = connection?.protocol === "openai-compatible";
  const omitOff = profile?.reasoning === "off" && profile.reasoning_send_disabled === false;
  const missingParameter = customParameter && !parameter && !omitOff;
  const toggleParameter = isThinkingToggle(parameter);
  let parameterError = "";
  if (customParameter && !supportsParameter) {
    parameterError = t("profileCustomParameterProtocol");
  } else if (parameter) {
    try { normalizeReasoningParameter(parameter, connection?.protocol); }
    catch { parameterError = t("profileCustomParameterInvalid"); }
  }
  const parameterHelp = parameter === "enable_thinking" || parameter === "chat_template_kwargs.enable_thinking"
    ? "profileParameterBoolean" : parameter === "thinking.type"
      ? "profileParameterSwitch" : "profileParameterEffort";
  const suggestions = findGatewayPreset(connection?.preset, connection?.protocol, connection?.base_url)?.models;
  const providerLabel = (item) => profileConnection(item)?.name || t("modelProviderNotConfigured");
  const changed = Boolean(draft && profileSnapshot({ ...draft, reasoning_parameter: parameter }) !== baseline);
  const editProfile = (change) => {
    setTest(null);
    setDraft((current) => current ? { ...current, ...change } : current);
  };
  const closeEditor = () => {
    setDraft(null);
    setBaseline("");
    setMode("");
    setTest(null);
    setRemoveOpen(false);
    setDiscardOpen(false);
  };
  const leaveEditor = () => {
    if (changed) {
      setDiscardOpen(true);
      return;
    }
    closeEditor();
  };
  const openDraft = (next, nextMode) => {
    setTest(null);
    setDraft(next);
    setParameterSource(next.reasoning_parameter?.trim() ? "custom" : "provider");
    setBaseline(profileSnapshot(next));
    setMode(nextMode);
  };
  const confirmEditor = () => {
    const name = String(draft?.name || "").trim();
    const model = String(draft?.model || "").trim();
    if (disabled || !name || !model || !draft.connection_id || !changed || missingParameter || parameterError) return;
    const next = { ...draft, name, model };
    if (parameter) next.reasoning_parameter = parameter;
    else delete next.reasoning_parameter;
    if (creating) {
      let suffix = 1;
      while (profiles.some((p) => p.id === `profile-${suffix}`)) suffix += 1;
      const id = `profile-${suffix}`;
      onChange({
        ...value,
        profiles: [...profiles, { ...next, id }],
        assignments: assignments.main ? assignments : { ...assignments, main: id },
      });
    } else {
      onChange({
        ...value,
        profiles: profiles.map((item) => item.id === draft.id ? next : item),
      });
    }
    closeEditor();
  };
  const removeProfile = () => {
    if (!profile?.id || Object.values(assignments).includes(profile.id)) return;
    onChange({ ...value, profiles: profiles.filter((item) => item.id !== profile.id) });
    closeEditor();
  };
  const add = () => openDraft({ name: "", model: "", reasoning: "auto", connection_id: connections[0]?.id || "" }, "create");
  const ready = Boolean(String(draft?.name || "").trim() && String(draft?.model || "").trim() && draft?.connection_id);
  const assigned = Boolean(profile?.id && Object.values(assignments).includes(profile.id));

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
                <span className="flex min-w-0 items-center gap-2 whitespace-normal [overflow-wrap:anywhere]">
                  <ProviderLogo connection={profileConnection(p)} />
                  <span className="min-w-0">
                    <span className="block font-medium">{p.name || p.model || t("profileUnnamed")}</span>
                    <span className="block text-xs text-(--text-muted)">{providerLabel(p)} · {p.model || t("profileNoModel")}</span>
                  </span>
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
      <Input id={profileId(key)} type="number" min={key === "max_retries" ? 0 : 1} max={key === "max_retries" ? 10 : undefined} step="1" disabled={disabled}
        value={profile[key] == null || profile[key] === "" ? "" : Number(profile[key]) / multiplier}
        placeholder={t("profileUseDefault")}
        onChange={(event) => editProfile({ [key]: event.target.value === "" ? null : Number(event.target.value) * multiplier })} />
    </SettingsField>
  );

  const tokenLimit = (key, label, options) => (
    <SettingsField id={profileId(key)} label={t(label)} help={t("modelTokenPresetsHelp")}>
      <SettingsNumberPresets id={profileId(key)} label={t(label)} options={options}
        min={1} step={1} disabled={disabled} value={profile[key] ?? ""}
        placeholder={t("profileUseDefault")}
        onChange={(next) => editProfile({ [key]: next === "" ? null : Number(next) })} />
    </SettingsField>
  );

  if (assignmentsOnly) {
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
              {!profile && <>
              {!connections.length && <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-(--text-muted)">{t("profileNoProvider")}</p>
                <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onOpenProviders}>{t("profileProviderAdd")}</Button>
              </div>}
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-(--text-muted)">{t("profileSharedConnection")}</span>
                <Button type="button" variant="outline" size="sm" disabled={disabled || !connections.length} onClick={add}>{t("profileAdd")}</Button>
              </div>
              {profiles.length > 0 && <div className="divide-y divide-(--border-default) rounded-lg border border-(--border-default)">
                {profiles.map((p) => {
                  const used = Object.keys(assignments).filter((key) => assignments[key] === p.id).map(purposeLabel);
                  return <div key={p.id} className="flex items-start justify-between gap-2 p-3">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <ProviderLogo connection={profileConnection(p)} className="mt-0.5" />
                      <div className="min-w-0">
                      <div className="break-words text-[13px] font-medium">{p.name || t("profileUnnamed")}</div>
                      <div className="break-all text-xs text-(--text-muted)">{providerLabel(p)} · {p.model || t("profileNoModel")} · {reasoningLabel(p.reasoning || "auto", p.reasoning_parameter)}</div>
                      {used.length > 0 && <div className="mt-1 text-xs text-(--text-muted)">{used.join(" · ")}</div>}
                      </div>
                    </div>
                    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => openDraft({ ...p }, "edit")}>{t("profileEdit")}</Button>
                  </div>;
                })}
              </div>}
              </>}
              {profile && (
                <>
                <Button type="button" className="self-start" variant="ghost" size="icon-sm" aria-label={t("profileBackToModels")}
                  onClick={leaveEditor}><CaretLeft size={16} /></Button>
                <SettingsSection className="rounded-lg border border-(--border-default) bg-(--bg-subtle) p-3 sm:p-4"
                  title={t(creating ? "profileCreateTitle" : "profileEditorTitle")} description={t("profileEditorDraft")}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <SettingsField id={profileId("name")} label={t("profileName")}>
                      <Input id={profileId("name")} disabled={disabled} value={profile.name} onChange={(event) => editProfile({ name: event.target.value })} />
                    </SettingsField>
                    <SettingsField id={profileId("connection")} label={t("profileProviderConnection")}>
                      {connections.length ? (
                        <GatewayProviderPicker title={t("profileSelectProvider")} connections={connections} selected={profile.connection_id}
                          disabled={disabled} onSelect={(item) => {
                            if (item.id !== profile.connection_id) editProfile({ connection_id: item.id, model: "" });
                          }}>
                          <Button id={profileId("connection")} type="button" variant="outline" disabled={disabled}
                            className="settings-field-action w-full min-w-0 justify-start text-left font-normal">
                            <ProviderLogo connection={connection} />
                            <span className="min-w-0 truncate">{connection?.name || t("profileSelectProvider")}</span>
                            <CaretRight size={14} aria-hidden="true" className="ml-auto text-(--text-muted)" />
                          </Button>
                        </GatewayProviderPicker>
                      ) : (
                        <Button type="button" variant="outline" size="sm" className="settings-field-action" disabled={disabled} onClick={onOpenProviders}>{t("profileProviderAdd")}</Button>
                      )}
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
                  <div className="grid min-w-0 gap-3">
                    {tokenLimit("max_context_tokens", "maxContextTokens", CONTEXT_TOKEN_PRESETS)}
                    {tokenLimit("max_output_tokens", "maxOutputTokens", OUTPUT_TOKEN_PRESETS)}
                  </div>
                  {(supportsParameter || customParameter) && (
                    <SettingsField id="profile-parameter-source" label={t("profileParameterSource")}>
                      <SettingsSegmentedControl idPrefix="profile-parameter-source" label={t("profileParameterSource")}
                        value={parameterSource} disabled={disabled} onValueChange={(next) => {
                          setParameterSource(next);
                          setTest(null);
                        }}
                        options={[
                          { value: "provider", label: t("profileParameterProvider") },
                          { value: "custom", label: t("profileParameterCustom") },
                        ]} />
                    </SettingsField>
                  )}
                  {customParameter && (
                    <SettingsField id={profileId("reasoning_parameter")} label={t("profileCustomParameter")}
                      description={parameterError || parameter ? undefined : t("profileCustomParameterHelp")}>
                      <Input id={profileId("reasoning_parameter")} disabled={disabled} required={!omitOff}
                        autoComplete="off" spellCheck={false} autoCapitalize="off" className="font-mono"
                        placeholder="enable_thinking / reasoning.effort"
                        value={profile.reasoning_parameter ?? ""} aria-invalid={Boolean(parameterError)}
                        aria-describedby={parameterError ? profileId("parameter-error") : undefined}
                        onChange={(event) => editProfile({ reasoning_parameter: event.target.value })} />
                      {parameterError && <p id={profileId("parameter-error")} role="alert" className="mt-1 text-xs text-(--accent-red)">{parameterError}</p>}
                    </SettingsField>
                  )}
                  <SettingsField label={t("profileReasoning")}
                    description={omitOff ? undefined : t(parameter && !parameterError ? parameterHelp : "profileReasoningHelp")}>
                    <SettingsSegmentedControl label={t("profileReasoning")} idPrefix="profile-settings-reasoning" disabled={disabled}
                      value={EFFORTS.includes(profile.reasoning) ? "effort" : profile.reasoning || "auto"}
                      onValueChange={(mode) => editProfile({ reasoning: mode === "effort" ? "medium" : mode })}
                      options={[{ value: "auto", label: t("profileReasoningDefault") }, { value: "effort", label: t(toggleParameter ? "profileReasoningOn" : "profileReasoningExplicit") }, { value: "off", label: t("profileReasoningOff") }]} />
                  </SettingsField>
                  {profile.reasoning === "off" && (
                    <SettingsField id={profileId("reasoning_send_disabled")} label={t("sendThinkingOff")}
                      description={t("sendThinkingOffHelp")} inline>
                      <Switch id={profileId("reasoning_send_disabled")} disabled={disabled} checked={!omitOff}
                        onCheckedChange={(checked) => editProfile({ reasoning_send_disabled: checked })} />
                    </SettingsField>
                  )}
                  {!toggleParameter && EFFORTS.includes(profile.reasoning) && (
                    <SettingsField label={t("reasoningEffort")}>
                      <ReasoningEffortStepper idPrefix={profileId("effort")} value={profile.reasoning}
                        disabled={disabled} onChange={(reasoning) => editProfile({ reasoning })} />
                    </SettingsField>
                  )}
                  <details>
                    <summary className="cursor-pointer text-[13px] text-(--text-secondary)">{t("profileAdvancedModel")}</summary>
                    <div className="mt-3 grid gap-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        {optionalNumber("timeout_ms", "profileTimeout", 1000)}
                        {optionalNumber("max_retries", "maxRetries")}
                      </div>
                      <SettingsField id={profileId("vision")} label={t("multimodalModel")} inline>
                        <Switch id={profileId("vision")} disabled={disabled} checked={profile.vision !== false}
                          onCheckedChange={(vision) => editProfile({ vision })} />
                      </SettingsField>
                    </div>
                  </details>
                  <div className="flex flex-wrap items-center gap-2">
                    {!creating && <>
                      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onOpenProviders}>
                        {t("modelProviderManage")}
                      </Button>
                      <Button type="button" variant="outline" size="sm" disabled={disabled || dirty || changed || missingParameter || Boolean(parameterError) || test?.pending}
                        onClick={async () => {
                          const id = profile.id;
                          setTest({ id, pending: true });
                          try { setTest({ id, ok: Boolean((await onTestProfile(id))?.ok) }); }
                          catch { setTest({ id, ok: false }); }
                        }}>{t(test?.pending ? "checkingModel" : "checkSavedModel")}</Button>
                    </>}
                    <div className="ml-auto flex items-center gap-2">
                      {!creating && (
                        <Button type="button" variant="destructive" size="sm" disabled={disabled || assigned}
                          onClick={() => setRemoveOpen(true)}>{t("profileRemove")}</Button>
                      )}
                      <Button type="button" size="sm" disabled={disabled || !ready || !changed || missingParameter || Boolean(parameterError)} onClick={confirmEditor}>
                        {t("profileCreateConfirm")}
                      </Button>
                    </div>
                  </div>
                  <span role="status" className="text-xs text-(--text-muted)">
                    {!ready ? t("profileCreateRequired")
                      : !creating && !changed && dirty ? t("saveBeforeTest")
                      : !creating && !changed && test?.id === profile.id && !test.pending ? t(test.ok ? "modelConnected" : "modelCheckFailed") : ""}
                  </span>
                  {assigned && <span className="text-xs text-(--text-muted)">{t("profileAssignedCannotRemove")}</span>}
                </SettingsSection>
                </>
              )}
      <ConfirmDialog open={removeOpen} title={t("profileRemoveConfirmTitle")}
        description={t("profileRemoveConfirmHelp").replace("{{name}}", profile?.name?.trim() || profile?.model || t("profileUnnamed"))}
        cancelLabel={t("cancel")} confirmLabel={t("profileRemove")}
        onOpenChange={setRemoveOpen} onConfirm={removeProfile} />
      <ConfirmDialog open={discardOpen}
        title={t(creating ? "profileDiscardCreateTitle" : "profileDiscardEditTitle")}
        description={t(creating ? "profileDiscardCreateHelp" : "profileDiscardEditHelp")}
        cancelLabel={t("keepEditing")} confirmLabel={t(creating ? "profileDiscardCreate" : "profileDiscardEdit")}
        onOpenChange={setDiscardOpen} onConfirm={closeEditor} />
    </div>
  );
}
