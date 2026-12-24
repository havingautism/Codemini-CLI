import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretDown, CaretUp, X } from '@/lib/icons';
import { ElicitationForm } from '@/components/assistant-ui/elements/elicitation-form';
import { OptionList } from '@/components/assistant-ui/elements/option-list';
import { answerField, ghostButton, inkButton } from '@/components/assistant-ui/elements/surfaces';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { parseMaybeJson } from '@/lib/tool-card-display.js';
import { cn } from '@/lib/utils';
import { t } from '../../i18n/index.js';

function initialAnswers(questions = []) {
  return Object.fromEntries(questions.map((question) => [
    question.id,
    question.type === 'checkbox' ? [] : '',
  ]));
}

function OptionLabel({ option }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5 break-words">
      <span className="text-[13px] font-medium leading-5 text-(--text-primary)">{option.label}</span>
      {option.description && (
        <span data-option-description className="text-[12px] leading-5 text-(--text-secondary)">{option.description}</span>
      )}
    </span>
  );
}

function QuestionOptions({ question, value, other, onChange, onOtherChange, disabled, readOnly }) {
  const options = question.options || [];
  const multiple = question.type === 'checkbox';
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {question.type === 'select' ? (
        <Select value={value} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger aria-label={question.label} className="w-full [&_[data-option-description]]:hidden">
            <SelectValue placeholder={question.placeholder || t('userInputSelectPlaceholder')} />
          </SelectTrigger>
          <SelectContent position="popper" className="max-w-[min(32rem,calc(100vw-2rem))]">
            <SelectGroup>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}><OptionLabel option={option} /></SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      ) : (
        <OptionList
          aria-label={question.label}
          className="max-w-none border-0 bg-transparent p-0 dark:bg-transparent"
          options={options.map(option => ({ ...option, id: option.value, disabled }))}
          selectionMode={multiple ? 'multiple' : 'single'}
          value={multiple ? value : [value]}
          onValueChange={ids => onChange?.(multiple ? ids : ids[0])}
        />
      )}
      {question.allow_other && readOnly && other && (
        <p className={cn(answerField, 'whitespace-pre-wrap wrap-anywhere')}>{other}</p>
      )}
      {question.allow_other && !readOnly && (
        <input
          aria-label={`${question.label} — ${t('userInputOtherPlaceholder')}`}
          className={answerField}
          disabled={disabled}
          value={other}
          placeholder={t('userInputOtherPlaceholder')}
          onChange={event => onOtherChange(event.target.value)}
        />
      )}
    </div>
  );
}

function settledQuestionValues(question, answer) {
  const values = (Array.isArray(answer) ? answer : [answer])
    .filter((value) => value != null && value !== '')
    .map(String);
  if (question.type === 'text') return { value: values.join('\n'), other: '' };

  const options = new Set(question.options?.map((option) => option.value));
  const selected = [];
  const supplements = [];
  for (const value of values) {
    if (options.has(value) && !selected.includes(value) &&
      (question.type === 'checkbox' || !selected.length)) {
      selected.push(value);
    } else {
      supplements.push(value);
    }
  }
  return {
    value: question.type === 'checkbox' ? selected : selected[0] || '',
    other: supplements.join(' · '),
  };
}

function normalizeQuestions(questions = []) {
  return (Array.isArray(questions) ? questions : []).map((question, index) => {
    const options = (Array.isArray(question?.options) ? question.options : [])
      .map((option) => ({
        label: String(option?.label || option?.value || '').trim(),
        value: String(option?.value || option?.label || '').trim(),
        ...(String(option?.description || '').trim()
          ? { description: String(option.description).trim() }
          : {}),
      }))
      .filter((option) => option.label && option.value);
    const type = ['text', 'select', 'radio', 'checkbox'].includes(question?.type)
      ? question.type
      : question?.multi_select === true
        ? 'checkbox'
        : options.length > 0
          ? 'radio'
          : 'text';
    return {
      id: String(question?.id || `question_${index + 1}`).trim(),
      label: String(question?.question || question?.label || `Question ${index + 1}`).trim(),
      type,
      required: question?.required === true,
      multiline: type === 'text' && question?.multiline === true,
      allow_other: ['select', 'radio', 'checkbox'].includes(type) && question?.allow_other !== false,
      ...(String(question?.placeholder || '').trim() ? { placeholder: String(question.placeholder).trim() } : {}),
      ...(options.length ? { options } : {}),
    };
  }).filter((question) => question.id && question.label);
}

export function requestFromToolCard(card) {
  const parsed = parseMaybeJson(card?.arguments) || {};
  return {
    title: String(parsed.title || '').trim(),
    description: String(parsed.description || '').trim(),
    questions: normalizeQuestions(parsed.questions),
    submit_label: String(parsed.submit_label || '').trim(),
  };
}

export function resultFromToolCard(card) {
  const parsed = parseMaybeJson(card?.result);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

export function UserInputCard({ request, result = null, disabled = false, onRespond }) {
  const questions = useMemo(() => normalizeQuestions(request?.questions), [request?.questions]);
  const [answers, setAnswers] = useState(() => initialAnswers(questions));
  const [otherAnswers, setOtherAnswers] = useState({});
  const [page, setPage] = useState(0);
  const [customResponse, setCustomResponse] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const submittingRef = useRef(false);
  const readOnly = Boolean(result) || typeof onRespond !== 'function';
  const locked = disabled || submitting;

  useEffect(() => {
    if (!disabled) return;
    submittingRef.current = false;
    setSubmitting(false);
  }, [disabled]);

  if (!request) return null;

  const normalizedAnswers = Object.fromEntries(questions.flatMap((question) => {
    const value = answers[question.id];
    const other = String(otherAnswers[question.id] || '').trim();
    if (question.type === 'checkbox') {
      const selected = Array.isArray(value) ? value : [];
      const resolved = other ? [...selected, other] : selected;
      return resolved.length ? [[question.id, resolved]] : [];
    }
    const selected = String(value || '').trim();
    const resolved = selected && other ? [selected, other] : selected || other;
    return resolved ? [[question.id, resolved]] : [];
  }));

  const missingRequired = questions.some((question) => question.required && !normalizedAnswers[question.id]);
  const pageIndex = Math.min(page, Math.max(questions.length - 1, 0));
  const question = questions[pageIndex];
  // Simple fields share one form. Keep pagination for long or rich questions.
  const together = questions.length > 1 && questions.length <= 3 && questions.every(q =>
    q.type === 'text' || (q.type === 'radio' && !q.allow_other && q.options?.length &&
      q.options.every(option => !option.description && option.value === option.label)));
  const last = together || pageIndex >= questions.length - 1;
  const title = String(request.title || '').trim();
  const customTitle = /^need your input$/i.test(title) || title === t('userInputTitle') ? '' : title;
  const label = customTitle || question?.label || t('userInputTitle');
  const canContinue = !question
    ? Boolean(customResponse.trim())
    : last
      ? !missingRequired
      : !question.required || Boolean(normalizedAnswers[question.id]);

  function goTo(index) {
    if (index < 0 || index >= questions.length || index === pageIndex) return;
    setPage(index);
  }

  async function respond(status, response = {}) {
    if (readOnly || disabled || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setFailed(false);
    try {
      if (await onRespond(request.id, {
        status,
        answers: status === 'skipped' ? {} : normalizedAnswers,
        ...response,
      })) return;
    } catch {
      // Keep the draft available to retry.
    }
    submittingRef.current = false;
    setSubmitting(false);
    setFailed(true);
  }

  const navigationLocked = !result && locked;
  const pager = !together && questions.length > 1 && (
    <div className="me-auto flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
      <button type="button" className={cn(ghostButton, "size-7 disabled:opacity-40")} aria-label={t('userInputPreviousQuestion')} disabled={pageIndex === 0 || navigationLocked} onClick={() => goTo(pageIndex - 1)}><CaretUp size={14} aria-hidden="true" /></button>
      <span aria-live="polite">{pageIndex + 1}/{questions.length}</span>
      <button type="button" className={cn(ghostButton, "size-7 disabled:opacity-40")} aria-label={t('userInputNextQuestion')} disabled={last || navigationLocked} onClick={() => goTo(pageIndex + 1)}><CaretDown size={14} aria-hidden="true" /></button>
    </div>
  );

  const skipped = result?.status === 'skipped';
  const custom = String(result?.custom_response || '').trim();
  const settled = result && question
    ? settledQuestionValues(question, skipped ? undefined : result.answers?.[question.id])
    : null;
  const value = settled?.value ?? answers[question?.id] ?? '';
  const status = result
    ? t(skipped ? 'userInputSkipped' : 'userInputSubmitted')
    : t(readOnly ? 'userInputUnavailable' : 'userInputWaiting');
  const submit = () => {
    if (!canContinue || locked || readOnly) return;
    if (!question) respond('submitted', { custom_response: customResponse.trim() });
    else if (last) respond('submitted');
    else goTo(pageIndex + 1);
  };
  const skip = () => last ? respond('skipped') : goTo(pageIndex + 1);
  const submitLabel = (last && request.submit_label) || t('userInputSubmit');
  const skipAll = !last && !readOnly && (
    <button type="button" className={cn(ghostButton, 'size-7 shrink-0')}
      aria-label={t('userInputSkipRequest')} title={t('userInputSkipRequest')}
      disabled={locked} onClick={() => respond('skipped')}>
      <X size={15} aria-hidden="true" />
    </button>
  );
  const notice = !readOnly && (
    <>
      {disabled && <p role="status" className="text-xs text-muted-foreground">{t('interactionReconnecting')}</p>}
      {!disabled && failed && <p role="alert" className="text-xs text-red-500">{t('interactionSubmitFailed')}</p>}
      {question && !canContinue && <span className="sr-only">{t('userInputRequiredHint')}</span>}
    </>
  );
  const update = next => setAnswers(current => ({ ...current, [question.id]: next }));
  const choices = question && question.type !== 'text' && (
    <QuestionOptions
      question={question}
      readOnly={readOnly}
      disabled={locked || readOnly}
      value={value}
      other={settled?.other ?? otherAnswers[question.id] ?? ''}
      onChange={update}
      onOtherChange={text => setOtherAnswers(current => ({ ...current, [question.id]: text }))}
    />
  );

  if (!together && !custom && (question?.type === 'radio' || question?.type === 'checkbox')) {
    return (
      <section aria-label={label} className="aui-options flex max-h-[min(46dvh,400px)] w-full min-w-0 flex-col gap-3 rounded-2xl border border-border/60 bg-background px-3 py-4 text-foreground dark:bg-popover">
        <div key={question.id} className="min-h-0 space-y-2 overflow-y-auto overscroll-contain">
          <div className="flex items-start gap-2 px-2">
            <div className="min-w-0 flex-1">
              {customTitle && customTitle !== question.label && <p className="text-xs text-muted-foreground">{customTitle}</p>}
              <h3 aria-live="polite" className="text-sm font-medium leading-6 wrap-anywhere">{question.label}{question.required && ' *'}</h3>
              {question.type === 'checkbox' && <span className="text-xs text-muted-foreground">{t('userInputMultiple')}</span>}
              {request.description && <p className="text-xs text-muted-foreground wrap-anywhere">{request.description}</p>}
            </div>
            {skipAll}
          </div>
          {choices}
          {notice}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-1">
          {pager}
          {readOnly ? <span className="text-xs text-muted-foreground">{status}</span> : (
            <>
              <button type="button" className={cn(ghostButton, 'h-8 px-3.5 text-xs')} disabled={locked} onClick={skip}>
                {t('userInputSkip')}
              </button>
              <button type="button" className={cn(inkButton, 'h-8 rounded-full px-3.5 text-xs font-medium disabled:opacity-40')}
                disabled={locked || !canContinue} onClick={submit}>{submitLabel}</button>
            </>
          )}
        </div>
      </section>
    );
  }

  const freeText = Boolean(custom) || !question;
  const fields = freeText ? [{
    name: 'custom', label: t('userInputCustom'), kind: 'text',
    value: custom || customResponse, required: true, multiline: true,
    placeholder: t('userInputCustomPlaceholder'),
  }] : (together ? questions : [question]).filter(q => q.type !== 'select').map(q => ({
    name: q.id,
    label: q.label,
    kind: q.type === 'radio' ? 'choice' : 'text',
    options: q.options?.map(option => option.value),
    value: result ? settledQuestionValues(q, result.answers?.[q.id]).value : answers[q.id] ?? '',
    required: q.required,
    multiline: q.multiline,
    placeholder: q.placeholder,
  }));
  return (
    <ElicitationForm
      key={freeText ? 'custom' : question.id}
      className="max-h-[min(46dvh,400px)] min-w-0 max-w-none rounded-2xl text-foreground"
      aria-label={label}
      server={customTitle || 'Codemini'}
      message={request.description}
      fields={fields}
      state={result ? (skipped ? 'declined' : 'accepted') : 'request'}
      statusLabel={status}
      disabled={locked || readOnly}
      acceptDisabled={!canContinue}
      acceptLabel={submitLabel}
      declineLabel={t('userInputSkip')}
      leading={<>{!custom && pager}{skipAll}</>}
      onFieldChange={(id, text) => freeText ? setCustomResponse(text) : setAnswers(current => ({ ...current, [id]: text }))}
      onAccept={submit}
      onDecline={skip}
    >
      {!together && !freeText && choices && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{question.label}{question.required && ' *'}</p>
          {choices}
        </div>
      )}
      {notice}
    </ElicitationForm>
  );
}
