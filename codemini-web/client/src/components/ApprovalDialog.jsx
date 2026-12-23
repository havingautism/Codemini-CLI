import { HorizontalScrollViewport } from "@/components/HorizontalScrollStrip.jsx";
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { EllipsisIcon, ShieldAlertIcon, Trash2Icon } from 'lucide-react';
import { CodeBlockCopyButton } from 'streamdown';
import { ApprovalCard as AssistantApprovalCard } from '@/components/assistant-ui/elements/approval-card';
import { field, ghostButton } from '@/components/assistant-ui/elements/surfaces';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { t } from '../../i18n/index.js';
import { CHAT_ACTION_NAMES } from '@/lib/chat-action-names.js';
import { isShellToolName } from '@/lib/tool-names.js';

function riskDotClass(risk) {
  const level = String(risk || '').trim().toLowerCase();
  if (level === 'low') return 'bg-(--accent-green)';
  if (level === 'medium') return 'bg-(--accent-amber)';
  if (level === 'high') return 'bg-(--accent-red)';
  return 'bg-(--text-muted)';
}

function localizeRisk(risk) {
  const level = String(risk || '').trim().toLowerCase();
  if (level === 'low') return t('approvalRiskLow');
  if (level === 'medium') return t('approvalRiskMedium');
  if (level === 'high') return t('approvalRiskHigh');
  return String(risk || '');
}

function localizeRecommendation(recommendation) {
  const value = String(recommendation || '').trim().toLowerCase();
  if (value === 'allow') return t('approvalRecommendAllow');
  if (value === 'deny') return t('approvalRecommendDeny');
  return String(recommendation || '');
}

function detectVariant(toolName, details) {
  if (toolName === 'delete') return 'delete';
  if (isShellToolName(toolName)) return 'run';
  if (toolName === 'edit') return 'edit';
  if (toolName === 'create') return 'create';
  if (toolName === 'write') return 'write';
  if (toolName === 'apply_patch') return 'apply_patch';
  if (details?.planApproval) return 'plan';
  if (details?.reflectApproval) return 'reflect';
  return 'generic';
}

function parseArgs(args) {
  if (!args) return {};
  try {
    const obj = typeof args === 'string' ? JSON.parse(args) : args;
    return { ...obj, _raw: JSON.stringify(obj, null, 2) };
  } catch { return { _raw: String(args) }; }
}

function DetailRow({ label, value }) {
  return (
    <div className="flex min-w-0 gap-3 py-1 text-xs leading-5">
      <span className="w-20 shrink-0 text-(--text-muted)">{label}</span>
      <span className="min-w-0 whitespace-pre-wrap wrap-anywhere text-(--text-primary)">{String(value)}</span>
    </div>
  );
}

function ApprovalRisk({ risk }) {
  return (
    <div className="inline-flex shrink-0 items-center gap-1.5 text-xs text-(--text-secondary)">
      <span className={cn('size-1.5 shrink-0 rounded-full', riskDotClass(risk))} aria-hidden />
      <span className="wrap-anywhere">{t('approvalFieldRisk')} {localizeRisk(risk)}</span>
    </div>
  );
}

function PreviewRow({ label, value }) {
  if (value == null || value === '') return null;
  return (
    <div className="py-1.5 min-w-0">
      <div className="mb-1 text-[11px] font-medium text-(--text-muted)">{label}</div>
      <HorizontalScrollViewport as="pre" className={cn(field, 'max-h-40 overflow-auto rounded-xl px-3.5 py-2.5 font-mono text-xs text-foreground/80 whitespace-pre-wrap wrap-anywhere')}>
        {String(value)}
      </HorizontalScrollViewport>
    </div>
  );
}

function OutsideWorkspaceNotice({ details }) {
  const outside = details?.outsideWorkspaceMutation;
  if (!outside?.outsideWorkspace) return null;
  const paths = Array.isArray(outside.paths) ? outside.paths.filter(Boolean) : [];
  return (
    <div className="mb-3 rounded-lg border border-(--accent-amber) bg-(--bg-secondary) p-3">
      <div className="mb-1 text-[12px] font-semibold text-(--accent-amber)">
        {t('outsideWorkspaceApprovalWarning')}
      </div>
      <div className="text-[11px] leading-5 text-(--text-secondary)">
        {t('outsideWorkspaceApprovalDescription')}
      </div>
      <DetailRow label={t('approvalFieldProject')} value={outside.workspaceRoot || '-'} />
      <DetailRow label={t('approvalFieldPath')} value={paths.join('\n') || '-'} />
    </div>
  );
}

function approvalDetails(variant, parsed, scope) {
  const rows = [];
  const add = (key, value) => rows.push({ label: t(key), value: String(value) });
  if (['delete', 'create', 'write', 'edit'].includes(variant)) {
    add('approvalFieldFile', parsed.path || parsed.file_path || parsed.name || '-');
    if (variant === 'delete') add('approvalFieldType', parsed.type || 'file');
    if (variant === 'edit') add('approvalFieldAction', parsed.kind || parsed.mode || 'edit');
    if (variant === 'write' && parsed.overwrite) add('approvalFieldAction', 'overwrite');
  }
  if (scope) add('approvalRememberScope', scope.join(' · '));
  return rows;
}

function ApprovalBody({ variant, parsed, details }) {
  if (variant === 'delete') {
    return parsed.type === 'directory' ? (
      <p className="text-xs text-muted-foreground">{t('approvalRecursiveDeleteNotice')}</p>
    ) : null;
  }
  if (variant === 'run') {
    return details?.policyBlock?.reason
      ? <DetailRow label={t('approvalFieldPolicy')} value={details.policyBlock.reason} />
      : null;
  }
  if (variant === 'edit') {
    return (
      <>
        <PreviewRow label={t('approvalFieldOld')} value={parsed.old_string ?? parsed.old_text} />
        <PreviewRow label={t('approvalFieldNew')} value={parsed.new_string ?? parsed.new_text ?? parsed.new_content ?? parsed.content} />
      </>
    );
  }
  if (variant === 'create' || variant === 'write') {
    return <PreviewRow label={t('approvalFieldContent')} value={parsed.content} />;
  }
  if (variant === 'apply_patch') {
    const patchText = String(parsed.patch_text || parsed.input || '');
    const files = [...patchText.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)]
      .map((match) => match[1])
      .filter(Boolean);
    return (
      <>
        {files.length > 0 && <DetailRow label={t('approvalFieldFile')} value={files.join(', ')} />}
        <PreviewRow label={t('approvalFieldContent')} value={patchText} />
      </>
    );
  }
  if (variant === 'plan') {
    return (
      <>
        {details?.title && <p className="mb-2 text-[13px] leading-6 text-(--text-secondary)">{details.title}</p>}
        {details?.steps && (
          <ol className="list-decimal list-inside flex flex-col gap-1">
            {details.steps.map((step, i) => (
              <li key={i} className="text-[13px] leading-6 text-(--text-secondary)">{step.role || ''}: {step.title || ''}</li>
            ))}
          </ol>
        )}
      </>
    );
  }
  if (variant === 'reflect') {
    return (
      <>
        {details?.scope && <DetailRow label={t('approvalFieldScope')} value={details.scope} />}
        {details?.skillName && <DetailRow label={t('approvalFieldSkill')} value={details.skillName} />}
        {details?.targetPath && <DetailRow label={t('approvalFieldPath')} value={details.targetPath} />}
      </>
    );
  }
  return <PreviewRow label={t('approvalFieldArguments')} value={parsed._raw || '-'} />;
}

export function ApprovalCard({ request, disabled = false, onDecision }) {
  const feedbackId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!disabled) return;
    submittingRef.current = false;
    setSubmitting(false);
  }, [disabled]);

  if (!request) return null;
  const { id, toolName, arguments: args, details } = request;
  const variant = detectVariant(toolName, details);
  const parsed = parseArgs(args);
  const command = variant === 'run' ? String(parsed.command || '-') : '';
  const description = details?.description || details?.evaluation?.description;
  const shortDescription = typeof description === 'string' && description.length <= 38 && !description.includes('\n');
  const subtitle = shortDescription ? description : command ? t('approvalShellSubtitle') : toolName;
  const network = parsed.network_access === true || details?.networkRequested;
  const requestedMode = details?.sandboxRequestedMode || parsed.sandbox_permissions;
  const saves = details?.permission?.saves;
  const canRemember = Array.isArray(saves) && saves.length > 0 && !requestedMode
    && !network && !details?.outsideWorkspaceMutation;
  const target = command || parsed.path || parsed.file_path;
  const showScope = canRemember && !(target && saves.length === 1 && saves[0] === target);
  const locked = disabled || submitting;

  const decide = async (actionName, payload = {}) => {
    if (disabled || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setFailed(false);
    try {
      if (await onDecision(id, actionName, payload)) return;
    } catch {
      // Keep the request available to retry.
    }
    submittingRef.current = false;
    setSubmitting(false);
    setFailed(true);
  };

  const titles = {
    delete: t('deleteApproval'),
    run: t('runApproval'),
    edit: t('editApproval'),
    create: t('createApproval'),
    write: t('writeApproval'),
    apply_patch: t('writeApproval'),
    plan: t('planApproval'),
    reflect: t('reflectApproval'),
    generic: t('approveTitle')
  };

  return (
    <AssistantApprovalCard
      state="request"
      className={cn('codemini-approval-request group/approval max-h-[min(44dvh,24rem)] min-w-0',
        variant === 'apply_patch' || variant === 'edit' ? 'max-w-lg' : 'max-w-[350px]')}
      title={details?.outsideWorkspaceMutation
        ? t('outsideWorkspaceApprovalTitle')
        : (titles[variant] || t('approveTitle'))}
      subtitle={subtitle}
      statusInfo={details?.risk && <ApprovalRisk risk={details.risk} />}
      icon={variant === 'delete' ? <Trash2Icon size={16} /> : command ? undefined : <ShieldAlertIcon size={16} />}
      command={command}
      commandAction={command && <CodeBlockCopyButton code={command} title={t('copyCode')} />}
      details={approvalDetails(variant, parsed, showScope ? saves : null)}
      alwaysAllowTitle={canRemember ? `${t('approvalRememberScope')}: ${saves.join(' · ')}` : undefined}
      headerAction={!feedbackOpen && (
        <button type="button" aria-label={t('approvalFeedback')} title={t('approvalFeedback')}
          className={cn(ghostButton, 'ms-auto size-7 shrink-0 pointer-fine:opacity-0 group-hover/approval:opacity-100 focus-visible:opacity-100')}
          disabled={locked} onClick={() => setFeedbackOpen(true)}>
          <EllipsisIcon size={16} />
        </button>
      )}
      variant={variant === 'delete' || details?.risk === 'high' ? 'destructive' : 'default'}
      disabled={locked}
      denyLabel={t('deny')}
      alwaysAllowLabel={t('approveAlways')}
      allowOnceLabel={t('approve')}
      onDeny={() => decide(CHAT_ACTION_NAMES.APPROVAL_REJECT)}
      onAlwaysAllow={canRemember ? () => decide(CHAT_ACTION_NAMES.APPROVAL_ALWAYS) : undefined}
      onAllowOnce={() => decide(CHAT_ACTION_NAMES.APPROVAL_APPROVE)}
      actions={feedbackOpen ? (
        <>
          <Button variant="ghost" className="rounded-full" disabled={locked} onClick={() => setFeedbackOpen(false)}>
            {t('cancel')}
          </Button>
          <Button
            className="rounded-full"
            disabled={locked || !feedback.trim()}
            onClick={() => decide(CHAT_ACTION_NAMES.APPROVAL_REJECT, { reason: feedback.trim() })}
          >
            {t('approvalFeedbackSubmit')}
          </Button>
        </>
      ) : undefined}
      notice={disabled ? (
        <p role="status" className="text-xs text-(--text-secondary)">{t('interactionReconnecting')}</p>
      ) : failed ? (
        <p role="alert" className="text-xs text-(--accent-red)">{t('interactionSubmitFailed')}</p>
      ) : null}
    >
      <OutsideWorkspaceNotice details={details} />
      {network && <p className="text-xs font-medium text-foreground">{t('approvalNetworkNotice')}</p>}
      {requestedMode && (
        <div className="mb-3 rounded-lg border border-(--accent-amber) bg-(--bg-secondary) p-3 text-[12px] font-medium leading-5 text-(--text-primary)">
          {t(String(requestedMode).replaceAll('_', '-') === 'danger-full-access'
            ? 'approvalOutsideSandboxNotice' : 'approvalWiderSandboxNotice')}
          {variant !== 'run' && details?.justification && <DetailRow label={t('approvalFieldInfo')} value={details.justification} />}
        </div>
      )}
      <ApprovalBody variant={variant} parsed={parsed} details={details} />
      {details?.evaluation?.failed ? (
        <DetailRow label={t('approvalFieldReview')} value={t('approvalEvaluationFailed')} />
      ) : details?.evaluation?.recommendation && (
        <DetailRow label={t('approvalFieldRecommend')} value={localizeRecommendation(details.evaluation.recommendation)} />
      )}
      {description && !shortDescription && <DetailRow label={t('approvalFieldInfo')} value={description} />}
      {details?.evaluation?.sideEffects && <DetailRow label={t('approvalFieldEffects')} value={details.evaluation.sideEffects} />}
      {feedbackOpen && (
        <div className="mt-2">
          <label htmlFor={feedbackId} className="mb-2 block text-[12px] font-medium text-(--text-secondary)">
            {t('approvalFeedbackPrompt')}
          </label>
          <Textarea
            id={feedbackId}
            autoFocus
            disabled={locked}
            value={feedback}
            placeholder={t('approvalFeedbackPlaceholder')}
            onChange={(event) => setFeedback(event.target.value)}
            className="min-h-20 bg-(--bg-primary)"
          />
        </div>
      )}
    </AssistantApprovalCard>
  );
}
