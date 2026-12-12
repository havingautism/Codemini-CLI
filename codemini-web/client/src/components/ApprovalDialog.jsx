import { HorizontalScrollViewport } from "@/components/HorizontalScrollStrip.jsx";
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { ReviewCommandBlock, ReviewSection } from '@/components/WorkflowReviewDialog.jsx';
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
    <div className="flex gap-3 py-1 min-w-0">
      <span className="text-[11px] font-medium text-(--text-muted) w-20 shrink-0">{label}</span>
      <span className="text-[12px] font-mono min-w-0 break-words text-(--text-primary)">{String(value)}</span>
    </div>
  );
}

function RiskDetailRow({ label, risk }) {
  if (!risk) return null;
  return (
    <div className="flex gap-3 py-1 min-w-0">
      <span className="text-[11px] font-medium text-(--text-muted) w-20 shrink-0">{label}</span>
      <span className="text-[12px] min-w-0 break-words text-(--text-primary) inline-flex items-center gap-2">
        <span
          className={cn('inline-block size-2 rounded-full shrink-0', riskDotClass(risk))}
          aria-hidden
        />
        <span className="font-mono">{localizeRisk(risk)}</span>
      </span>
    </div>
  );
}

function PreviewRow({ label, value }) {
  if (value == null || value === '') return null;
  return (
    <div className="py-1.5 min-w-0">
      <div className="mb-1 text-[11px] font-medium text-(--text-muted)">{label}</div>
      <HorizontalScrollViewport as="pre" className="max-h-40 overflow-auto rounded-md border border-(--border-default) bg-(--bg-secondary) px-2.5 py-2 font-mono text-[12px] leading-5 text-(--text-primary) whitespace-pre-wrap break-words">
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

function ApprovalBody({ variant, args, details, toolName }) {
  const parsed = parseArgs(args);
  if (variant === 'delete') {
    return (
      <>
        <DetailRow label={t('approvalFieldFile')} value={parsed.path || parsed.name || '-'} />
        <DetailRow label={t('approvalFieldType')} value={parsed.type || 'file'} />
        {parsed.type === 'directory' && (
          <p className="mt-2 text-[12px] text-(--text-secondary)">{t('approvalRecursiveDeleteNotice')}</p>
        )}
      </>
    );
  }
  if (variant === 'run') {
    return (
      <>
        {parsed.network_access === true && (
          <p className="mb-3 text-[12px] font-medium text-(--text-primary)">
            {t('approvalNetworkNotice')}
          </p>
        )}
        <ReviewSection label={t('approvalFieldCommand')}>
          <ReviewCommandBlock
            command={parsed.command || '-'}
            language={String(toolName).toLowerCase() === 'powershell' ? 'powershell' : 'bash'}
            className="max-h-[min(42vh,24rem)] overflow-auto overscroll-contain"
          />
        </ReviewSection>
        {details?.policyBlock?.reason && <DetailRow label={t('approvalFieldPolicy')} value={details.policyBlock.reason} />}
      </>
    );
  }
  if (variant === 'edit') {
    const kind = parsed.kind || parsed.mode || 'edit';
    return (
      <>
        <DetailRow label={t('approvalFieldTool')} value="edit" />
        <DetailRow label={t('approvalFieldFile')} value={parsed.path || '-'} />
        <DetailRow label={t('approvalFieldAction')} value={kind} />
        <PreviewRow label={t('approvalFieldOld')} value={parsed.old_string ?? parsed.old_text} />
        <PreviewRow label={t('approvalFieldNew')} value={parsed.new_string ?? parsed.new_text ?? parsed.new_content ?? parsed.content} />
      </>
    );
  }
  if (variant === 'create') {
    return (
      <>
        <DetailRow label={t('approvalFieldTool')} value="create" />
        <DetailRow label={t('approvalFieldFile')} value={parsed.path || '-'} />
        <PreviewRow label={t('approvalFieldContent')} value={parsed.content} />
      </>
    );
  }
  if (variant === 'write') {
    return (
      <>
        <DetailRow label={t('approvalFieldTool')} value="write" />
        <DetailRow label={t('approvalFieldFile')} value={parsed.path || '-'} />
        <DetailRow label={t('approvalFieldAction')} value={parsed.overwrite ? 'overwrite' : 'write'} />
        <PreviewRow label={t('approvalFieldContent')} value={parsed.content} />
      </>
    );
  }
  if (variant === 'apply_patch') {
    const patchText = String(parsed.patch_text || parsed.input || '');
    const files = [...patchText.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)]
      .map((match) => match[1])
      .filter(Boolean);
    return (
      <>
        <DetailRow label={t('approvalFieldTool')} value="apply_patch" />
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
  const titleId = useId();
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
  const requestedMode = details?.sandboxRequestedMode || args?.sandbox_permissions;
  const saves = details?.permission?.saves;
  const canRemember = Array.isArray(saves) && saves.length > 0 && !requestedMode
    && !details?.networkRequested && !details?.outsideWorkspaceMutation;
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
    <section aria-labelledby={titleId} className="codemini-question-card flex max-h-[min(44dvh,24rem)] min-w-0 flex-col">
      <h3 id={titleId} className="mb-2 shrink-0 text-sm font-semibold text-(--text-primary)">
        {details?.outsideWorkspaceMutation
          ? t('outsideWorkspaceApprovalTitle')
          : (titles[variant] || t('approveTitle'))}
      </h3>
      <div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain">
        <OutsideWorkspaceNotice details={details} />
        {requestedMode && (
          <div className="mb-3 rounded-lg border border-(--accent-amber) bg-(--bg-secondary) p-3 text-[12px] font-medium leading-5 text-(--text-primary)">
            {t(String(requestedMode).replaceAll('_', '-') === 'danger-full-access'
              ? 'approvalOutsideSandboxNotice' : 'approvalWiderSandboxNotice')}
            {variant !== 'run' && details?.justification && <DetailRow label={t('approvalFieldInfo')} value={details.justification} />}
          </div>
        )}
        <ApprovalBody variant={variant} args={args} details={details} toolName={toolName} />
        {canRemember && <DetailRow label={t('approvalRememberScope')} value={saves.join(' · ')} />}
        {details?.risk && <RiskDetailRow label={t('approvalFieldRisk')} risk={details.risk} />}
        {details?.evaluation?.failed ? (
          <DetailRow label={t('approvalFieldReview')} value={t('approvalEvaluationFailed')} />
        ) : details?.evaluation?.recommendation && (
          <DetailRow label={t('approvalFieldRecommend')} value={localizeRecommendation(details.evaluation.recommendation)} />
        )}
        {(details?.description || details?.evaluation?.description) && (
          <DetailRow label={t('approvalFieldInfo')} value={details.description || details.evaluation.description} />
        )}
        {details?.evaluation?.sideEffects && <DetailRow label={t('approvalFieldEffects')} value={details.evaluation.sideEffects} />}
        {feedbackOpen && (
          <div className="mt-2 rounded-lg border border-(--border-default) bg-(--bg-secondary) p-3">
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
      </div>
      <div className="mt-3 flex shrink-0 flex-col gap-2">
        {disabled && <p role="status" className="text-xs text-(--text-secondary)">{t('interactionReconnecting')}</p>}
        {!disabled && failed && <p role="alert" className="text-xs text-(--accent-red)">{t('interactionSubmitFailed')}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {feedbackOpen ? (
            <>
              <Button variant="ghost" disabled={locked} onClick={() => setFeedbackOpen(false)}>
                {t('cancel')}
              </Button>
              <Button
                disabled={locked || !feedback.trim()}
                onClick={() => decide(CHAT_ACTION_NAMES.APPROVAL_REJECT, { reason: feedback.trim() })}
              >
                {t('approvalFeedbackSubmit')}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => decide(CHAT_ACTION_NAMES.APPROVAL_REJECT)}
              >
                {t('deny')}
              </Button>
              <Button variant="ghost" disabled={locked} onClick={() => setFeedbackOpen(true)}>
                {t('approvalFeedback')}
              </Button>
              {canRemember && (
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() => decide(CHAT_ACTION_NAMES.APPROVAL_ALWAYS)}
                >
                  {t('approveAlways')}
                </Button>
              )}
              <Button
                disabled={locked}
                onClick={() => decide(CHAT_ACTION_NAMES.APPROVAL_APPROVE)}
              >
                {t('approve')}
              </Button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
