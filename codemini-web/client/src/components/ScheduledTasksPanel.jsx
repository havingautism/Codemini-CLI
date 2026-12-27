import { LibraryToolbar } from './LibraryToolbar';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ProjectSelector } from '@/components/ProjectSelector.jsx';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { projectOptions, timeZoneOptions } from '@/lib/workspace-picker';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ConfirmDialog } from '@/components/ConfirmDialog.jsx';
import { CheckCircle, Clock, DotsThreeVertical, FolderSimple, Info, PencilSimple, Play, Trash, WarningCircle } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { getApprovalModeOptions } from '@/lib/settings-options';
import { splitEmojiTitle } from '@/lib/emoji-title';
import {
  createScheduledTaskForm, latestScheduledRuns, scheduledFrequencyLabel, scheduledTaskFormPayload, scheduledGoalError,
  scheduledTaskNeedsReschedule, scheduledTaskState, visibleScheduledRuns, visibleScheduledTasks, scheduledAttentionKey,
} from '@/lib/scheduled-task-ui';
import * as api from '@/hooks/use-api';
import { getLocale, t } from '../../i18n/index.js';
import { nextTaskTime, normalizeTaskSchedule } from '@core/task-schedule.js';
import { DEFAULT_GOAL_ROUND_LIMIT } from '../../../../src/core/goal-rounds.js';

const FILTERS = ['all', 'enabled', 'paused', 'attention', 'history'];
const dateLabel = value => value ? new Date(value).toLocaleString(undefined, {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
}) : '—';
const fullDateLabel = value => value ? new Date(value).toLocaleString() : '—';
const frequencyLabel = schedule => scheduledFrequencyLabel(schedule, t, dateLabel);
const isActive = run => ['queued', 'running'].includes(run?.status);
const modeLabel = task => [t(`scheduledMode_${task.mode}`), task.goalOptions && 'Goal'].filter(Boolean).join(' · ');

function TaskStatus({ status }) {
  const Icon = status === 'completed' ? CheckCircle
    : ['failed', 'needs_attention', 'interrupted'].includes(status) ? WarningCircle : Clock;
  const label = status === 'enabled' ? t('scheduledEnabled') : status === 'paused' ? t('scheduledPaused') : t(`scheduledStatus_${status}`);
  return (
    <span className={cn('inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-1 text-[11px] font-medium leading-4',
      status === 'completed' ? 'bg-(--accent-green-bg) text-(--accent-green)'
        : status === 'failed' ? 'bg-(--accent-red-bg) text-(--accent-red)'
          : ['needs_attention', 'interrupted'].includes(status) ? 'bg-(--accent-orange-bg) text-(--accent-orange)'
            : isActive({ status }) ? 'bg-(--accent-blue-bg) text-(--accent-blue)'
              : 'bg-(--bg-primary)/40 text-(--text-secondary)')}>
      <Icon size={12} aria-hidden="true" /><span className="truncate">{label}</span>
    </span>
  );
}

function TaskChoice({ id, value, onChange, options }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent>{options.map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent>
    </Select>
  );
}

function TaskEditor({ task, projectDir, busy, error, onSave, onCancel, workerRunning }) {
  const prefix = useId();
  const [form, setForm] = useState(() => createScheduledTaskForm(task, projectDir));
  const [validationError, setValidationError] = useState('');
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [projects, setProjects] = useState([]);
  const [projectError, setProjectError] = useState('');
  useEffect(() => {
    let cancelled = false;
    api.fetchWebuiActiveProjects().then(result => { if (!cancelled) setProjects(result.active || []); })
      .catch(err => { if (!cancelled) setProjectError(err.message); });
    return () => { cancelled = true; };
  }, []);
  const locale = getLocale();
  const zones = useMemo(() => timeZoneOptions(locale, form.timeZone), [locale, form.timeZone]);
  const workspaces = [{ value: '', label: t('scheduledGeneral') }, ...projectOptions(projects, form.projectDir)];
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const goalError = scheduledGoalError(form);
  const preview = useMemo(() => {
    if (task?.enabled === false) return null;
    try {
      const schedule = normalizeTaskSchedule(scheduledTaskFormPayload(form, task).schedule);
      if (task?.nextRunAt && JSON.stringify(schedule) === JSON.stringify(task.schedule)) return task.nextRunAt;
      const next = nextTaskTime(schedule);
      return Date.parse(next) > Date.now() ? next : null;
    } catch {
      return null;
    }
  }, [task, form.type, form.time, form.at, form.minutes, form.days, form.timeZone, goalError]);
  const field = (key, label, control) => (
    <div className="form-field-stack">
      <label htmlFor={`${prefix}-${key}`}>{label}</label>
      {control}
    </div>
  );
  const submit = event => {
    event.preventDefault();
    if (goalError) return;
    setValidationError('');
    try { onSave(scheduledTaskFormPayload(form, task)); }
    catch { setValidationError(t('scheduledInvalidTime')); }
  };
  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="library-dialog-body min-h-0 flex-1 overflow-y-auto">
        <fieldset disabled={busy} className="min-w-0 space-y-5">
          {(error || validationError) && <p role="alert" className="rounded-xl bg-(--accent-red-bg) px-4 py-3 text-[12px] text-(--accent-red)">{validationError || error}</p>}
          <div>
            {field('prompt', t('scheduledPrompt'), <Textarea className="create-primary-input" id={`${prefix}-prompt`} value={form.prompt} rows={4} required autoFocus maxLength={form.goalEnabled ? 4000 : 50000} aria-invalid={goalError === 'scheduledGoalTooLong'} placeholder={t(form.goalEnabled ? 'goalObjectiveExample' : 'scheduledPromptHint')} onChange={event => set('prompt', event.target.value)} />)}
            <p className="form-field-hint">{t('scheduledAutoTitleHint')}</p>
          </div>
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <Checkbox className="mt-0.5 focus-visible:ring-2 focus-visible:ring-primary/50" id={`${prefix}-goal`}
                checked={form.goalEnabled} onCheckedChange={checked => set('goalEnabled', checked === true)}
                aria-describedby={`${prefix}-goal-hint`} />
              <div className="min-w-0">
                <label htmlFor={`${prefix}-goal`} className="block cursor-pointer text-[13px] font-medium leading-5 text-(--text-primary)">{t('scheduledGoalEnable')}</label>
                <p id={`${prefix}-goal-hint`} className="text-[12px] leading-5 text-(--text-muted)">{t('scheduledGoalHint')}</p>
              </div>
            </div>
            {form.goalEnabled && (
              <div className="grid items-start gap-x-4 gap-y-5 sm:grid-cols-2">
                {['criteria', 'constraints'].map(key => {
                  const label = key === 'criteria' ? 'goalCriteria' : 'goalConstraints';
                  return <div key={key}>{field(key, t(label), <Textarea id={`${prefix}-${key}`} rows={3} maxLength={2000} value={form[key]} placeholder={t(`${label}Example`)} onChange={event => set(key, event.target.value)} />)}</div>;
                })}
                {field('roundMode', t('goalRoundLimit'), <TaskChoice id={`${prefix}-roundMode`} value={form.roundMode} onChange={value => set('roundMode', value)}
                  options={[['default', t('goalDefaultRounds').replace('{limit}', DEFAULT_GOAL_ROUND_LIMIT)], ['custom', t('goalCustomRounds')], ['unlimited', t('goalUnlimitedRounds')]]} />)}
                {form.roundMode === 'custom' && field('customRounds', t('goalCustomRoundValue'), <Input id={`${prefix}-customRounds`} required inputMode="numeric" maxLength={16} value={form.customRounds}
                  aria-invalid={!!form.customRounds && goalError === 'scheduledGoalInvalidRounds'}
                  onChange={event => { if (/^\d*$/.test(event.target.value)) set('customRounds', event.target.value); }} />)}
                {goalError && (goalError === 'scheduledGoalTooLong' || form.customRounds) && <p role="alert" className="text-xs text-(--accent-red) sm:col-span-2">{t(goalError)}</p>}
              </div>
            )}
          </div>
          <div>
            {field('approval', t('approvalMode'), <TaskChoice id={`${prefix}-approval`} value={form.approvalMode} onChange={value => set('approvalMode', value)} options={getApprovalModeOptions().map(option => [option.value, option.label])} />)}
            <p className="form-field-hint">{getApprovalModeOptions().find(option => option.value === form.approvalMode)?.description} {t('scheduledApprovalHint')}</p>
          </div>
          <div className="grid items-start gap-x-4 gap-y-5 sm:grid-cols-2">
            {field('mode', t('executionMode'), <TaskChoice id={`${prefix}-mode`} value={form.mode} onChange={value => set('mode', value)} options={['normal', 'plan'].map(mode => [mode, t(`scheduledMode_${mode}`)])} />)}
            {field('project', t('scheduledProject'), <SearchableSelect id={`${prefix}-project`} value={form.projectDir} options={workspaces} onChange={value => set('projectDir', value)} searchPlaceholder={t('projectSearch')} emptyText={t('scheduledNoResults')} footer={{ label: t('projectBrowse'), onClick: () => setProjectPickerOpen(true) }} />)}
          </div>
          <div className="border-t border-(--separator) pt-5">
            <div className="grid items-start gap-x-4 gap-y-5 sm:grid-cols-2">
              {field('repeat', t('scheduledFrequency'), <TaskChoice id={`${prefix}-repeat`} value={form.type} onChange={value => set('type', value)} options={['once', 'interval', 'daily', 'weekly'].map(type => [type, t(`scheduledFrequency_${type}`)])} />)}
              {form.type === 'once' ? field('at', t('scheduledAt'), <Input id={`${prefix}-at`} type="datetime-local" value={form.at} required onChange={event => set('at', event.target.value)} />)
                : form.type === 'interval' ? field('minutes', t('scheduledMinutes'), <Input id={`${prefix}-minutes`} type="number" min={1} max={525600} step={1} required value={form.minutes} onChange={event => set('minutes', event.target.value)} />)
                  : field('time', t('scheduledTime'), <Input id={`${prefix}-time`} type="time" required value={form.time} onChange={event => set('time', event.target.value)} />)}
            </div>
            {form.type === 'weekly' && (
              <fieldset className="mt-5">
                <legend className="mb-2.5 text-[13px] font-medium text-(--text-secondary)">{t('scheduledDays')}</legend>
                <div className="grid grid-cols-7 gap-1.5">
                  {[1, 2, 3, 4, 5, 6, 7].map(day => (
                    <button key={day} type="button" aria-pressed={form.days.includes(day)}
                      onClick={() => set('days', form.days.includes(day) ? form.days.filter(item => item !== day) : [...form.days, day])}
                      className={cn('h-8 rounded-full text-[12px] font-medium transition-colors', form.days.includes(day) ? 'bg-(--control-selected) text-foreground' : 'bg-(--control-fill) text-muted-foreground hover:bg-(--control-hover)')}>
                      {t(`scheduledDay${day}`)}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            {['daily', 'weekly'].includes(form.type) && <div className="mt-5">{field('zone', t('scheduledTimezone'), <SearchableSelect id={`${prefix}-zone`} value={form.timeZone} options={zones} onChange={value => set('timeZone', value)} searchPlaceholder={t('timezoneSearch')} emptyText={t('scheduledNoResults')} />)}</div>}
          </div>
        </fieldset>
      </div>
      {projectError && <p role="status" className="px-6 pb-2 text-[12px] text-(--accent-orange)">{t('projectListFailed')} {projectError}</p>}
      <ProjectSelector open={projectPickerOpen} initialPath={form.projectDir} onOpenChange={setProjectPickerOpen} onOpenProject={path => { set('projectDir', path); }} />
      <DialogFooter>
        <span role="status" className="mr-auto self-center text-xs leading-5 text-(--text-muted)">
          {preview && <span className="mr-3 inline-block">{t('scheduledNext')} · {dateLabel(preview)}</span>}
          {t(workerRunning ? 'scheduledWorkerActiveShort' : 'scheduledWorkerIdleShort')}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>{t('cancel')}</Button>
          <Button type="submit" disabled={busy || !!goalError || (form.type === 'weekly' && !form.days.length)}>{busy ? t('loading') : t('save')}</Button>
        </div>
      </DialogFooter>
    </form>
  );
}

function TaskCard({ task, run, viewMode, busy, menuOpen, onMenuChange, onOpen, onEdit, onToggle, onRun, onDelete }) {
  const titleParts = splitEmojiTitle(task.name);
  const state = scheduledTaskState(task, run);
  const menuAction = action => { onMenuChange(''); action(task); };
  return (
    <article className="library-item" data-view={viewMode}>
      <button type="button" onClick={() => onOpen(task.id)} className="library-item-open" aria-label={`${t('scheduledOpenTask')}: ${task.name}`} />
      <div className="library-item-content">
        <span className="library-item-icon" aria-hidden="true">{titleParts.emoji || <Clock size={18} />}</span>
        <div className="library-item-text">
          <h2 className="library-item-title">{titleParts.title}</h2>
          <p className="library-item-preview">{task.prompt}</p>
        </div>
        <div className="library-item-meta">
          <TaskStatus status={state} />
          <span>{modeLabel(task)} · {frequencyLabel(task.schedule)}</span>
          {(task.nextRunAt || run?.finishedAt || run?.createdAt) && (
            <span>{task.nextRunAt ? t('scheduledNext') : t('scheduledLastRun')} · {dateLabel(task.nextRunAt || run.finishedAt || run.createdAt)}</span>
          )}
        </div>
      </div>
      <Popover open={menuOpen} onOpenChange={open => onMenuChange(open ? task.id : '')}>
        <PopoverTrigger asChild>
          <button type="button" aria-label={`${t('scheduledTaskActions')}: ${task.name}`} className="library-item-menu">
            <DotsThreeVertical size={18} />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-44 rounded-md p-1">
          {[
            [Play, 'scheduledRunNow', onRun, isActive(run)],
            [PencilSimple, 'edit', onEdit, false],
            [Clock, task.enabled ? 'scheduledPause' : scheduledTaskNeedsReschedule(task) ? 'scheduledReschedule' : 'scheduledResume', onToggle, false],
            [Trash, 'delete', onDelete, isActive(run)],
          ].map(([Icon, label, action, locked]) => (
            <button key={label} type="button" disabled={busy || locked} onClick={() => menuAction(action)}
              className={cn('flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[12px] disabled:cursor-not-allowed disabled:opacity-40', label === 'delete' ? 'text-(--accent-red) hover:bg-(--accent-red-bg)' : 'text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)')}>
              <Icon size={14} />{t(label)}
            </button>
          ))}
        </PopoverContent>
      </Popover>
    </article>
  );
}

function RunList({ runs, onOpenSession }) {
  if (!runs.length) return <p className="py-8 text-[13px] leading-6 text-(--text-muted)">{t('scheduledNoRuns')}</p>;
  return (
    <div className="divide-y divide-(--border-default)">
      {runs.map(run => (
        <article key={run.id} className="flex flex-wrap items-start gap-3 py-4">
          <div className="min-w-0 flex-1 basis-40">
            <h3 className="break-words text-[13px] font-medium text-(--text-primary)">{run.task.name}</h3>
            <p className="mt-1 text-[11px] leading-5 text-(--text-muted)">{fullDateLabel(run.startedAt || run.createdAt)} · {modeLabel(run.task)}</p>
            {run.error && run.status !== 'continued' && <p className={cn('mt-2 whitespace-pre-wrap break-words text-[12px] leading-5', run.status === 'needs_attention' ? 'text-(--text-secondary)' : 'text-(--accent-red)')}>{run.status === 'needs_attention' ? t(scheduledAttentionKey(run.error, run.task.goalOptions)) : run.error}</p>}
          </div>
          <TaskStatus status={run.status} />
          {run.sessionId && !isActive(run) && <Button variant={run.status === 'needs_attention' ? 'default' : 'ghost'} size="sm" onClick={() => onOpenSession(run.sessionId)}>{t(run.status === 'needs_attention' ? 'scheduledHandleRun' : 'scheduledOpenSession')}</Button>}
        </article>
      ))}
    </div>
  );
}

function TaskDetail({ task, recentRun, revision, busy, error, onOpenSession, onRun, onToggle, onEdit }) {
  const [runs, setRuns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    let cancelled = false;
    let requestId = 0;
    const load = async () => {
      const request = ++requestId;
      try {
        const result = await api.fetchScheduledTasks(task.id);
        if (!cancelled && request === requestId) { setRuns(result.runs); setLoadError(''); }
      } catch (err) { if (!cancelled && request === requestId) setLoadError(err.message); }
      finally { if (!cancelled && request === requestId) setLoading(false); }
    };
    load();
    return () => { cancelled = true; };
  }, [task.id, revision]);
  const active = runs.some(isActive) || isActive(recentRun);
  return (
    <div className="library-dialog-body min-h-0 overflow-y-auto">
      {(error || loadError) && <p role="alert" className="mb-4 rounded-xl bg-(--accent-red-bg) px-4 py-3 text-[12px] text-(--accent-red)">{error || loadError}</p>}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <TaskStatus status={scheduledTaskState(task, latestScheduledRuns(runs).get(task.id))} />
        <span className="text-[12px] text-(--text-muted)">{modeLabel(task)}</span>
        <div className="ml-auto flex flex-wrap gap-1">
          <Button size="sm" disabled={busy || loading || active} onClick={() => onRun(task)}><Play size={13} />{t('scheduledRunNow')}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => onToggle(task)}>{t(task.enabled ? 'scheduledPause' : scheduledTaskNeedsReschedule(task) ? 'scheduledReschedule' : 'scheduledResume')}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => onEdit(task)}><PencilSimple size={13} />{t('edit')}</Button>
        </div>
      </div>
      <section className="mb-6">
        <h3 className="mb-2 text-[12px] font-medium text-(--text-muted)">{t(task.goalOptions ? 'goalCardTitle' : 'scheduledPrompt')}</h3>
        <p className="whitespace-pre-wrap break-words text-[14px] leading-7 text-(--text-primary)">{task.prompt}</p>
        {task.goalOptions && <dl className="mt-3 grid gap-3 text-[13px] leading-5 sm:grid-cols-2">
          {task.goalOptions.criteria && <div><dt className="text-(--text-muted)">{t('goalCriteria')}</dt><dd className="whitespace-pre-wrap break-words">{task.goalOptions.criteria}</dd></div>}
          {task.goalOptions.constraints && <div><dt className="text-(--text-muted)">{t('goalConstraints')}</dt><dd className="whitespace-pre-wrap break-words">{task.goalOptions.constraints}</dd></div>}
          <div><dt className="text-(--text-muted)">{t('goalRoundLimit')}</dt><dd>{task.goalOptions.roundLimit === null ? t('goalUnlimitedRounds') : t('scheduledGoalRounds').replace('{limit}', task.goalOptions.roundLimit)}</dd></div>
        </dl>}
      </section>
      <dl className="grid gap-4 border-y border-(--separator) py-5 text-[12px] sm:grid-cols-2">
        {[
          ['scheduledFrequency', frequencyLabel(task.schedule)],
          ['approvalMode', getApprovalModeOptions().find(option => option.value === (task.approvalMode || 'auto'))?.label],
          ['scheduledNext', fullDateLabel(task.nextRunAt)],
          ['scheduledProject', task.projectDir],
          ['scheduledTimezone', task.schedule.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone],
        ].map(([label, value]) => <div key={label}><dt className="mb-1.5 text-(--text-muted)">{t(label)}</dt><dd className="break-words leading-5 text-(--text-primary)">{value}</dd></div>)}
      </dl>
      <section className="mt-5">
        <h3 className="text-[14px] font-medium text-(--text-primary)">{t('scheduledRuns')}</h3>
        {loading ? <Skeleton className="mt-4 h-16 w-full" /> : <RunList runs={runs} onOpenSession={onOpenSession} />}
      </section>
    </div>
  );
}

export default function ScheduledTasksPanel({ projectDir = '', onOpenSession, revision }) {
  const [data, setData] = useState({ tasks: [], runs: [], worker: {} });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editor, setEditor] = useState(undefined);
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [viewMode, setViewMode] = useState('grid');
  const [sort, setSort] = useState('next');
  const [menuId, setMenuId] = useState('');
  const mutationRef = useRef(false);
  const requestRef = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      const result = await api.fetchScheduledTasks();
      if (request === requestRef.current) setData(result);
    } catch (err) {
      if (request === requestRef.current) throw err;
    }
  }, []);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try { await refresh(); }
      catch (err) { if (!cancelled) setError(err.message); }
      finally { if (!cancelled) setLoading(false); }
    };
    load();
    return () => { cancelled = true; ++requestRef.current; };
  }, [refresh, revision]);
  const mutate = async action => {
    if (mutationRef.current) return false;
    mutationRef.current = true;
    setBusy(true); setError('');
    try { await action(); await refresh(); return true; }
    catch (err) { setError(err.message); return false; }
    finally { mutationRef.current = false; setBusy(false); }
  };
  const openEditor = task => { setError(''); setSelectedId(''); setEditor(task || null); };
  const openTask = id => { setError(''); setSelectedId(id); };
  const requestDelete = task => { setError(''); setPendingDelete(task); };
  const toggle = task => {
    if (scheduledTaskNeedsReschedule(task)) {
      openEditor({ ...task, enabled: true, schedule: { ...task.schedule, at: new Date(Date.now() + 3600000).toISOString() } });
      return;
    }
    return mutate(() => api.saveScheduledTask({ enabled: !task.enabled }, task.id));
  };
  const runNow = task => mutate(() => api.runScheduledTask(task.id));
  const save = async task => { if (await mutate(() => api.saveScheduledTask(task, editor?.id))) setEditor(undefined); };
  const latest = useMemo(() => latestScheduledRuns(data.runs), [data.runs]);
  const tasks = useMemo(() => visibleScheduledTasks(data.tasks, data.runs, { query, filter, sort }), [data.tasks, data.runs, query, filter, sort]);
  const runs = useMemo(() => visibleScheduledRuns(data.runs, query), [data.runs, query]);
  const selectedTask = data.tasks.find(task => task.id === selectedId);
  const history = filter === 'history';
  const workerNeeded = data.tasks.some(task => task.enabled) || data.runs.some(isActive);


  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="library-page mx-auto w-full max-w-[1540px] px-4 pb-12 pt-5 sm:px-7 lg:px-10 lg:pt-8">
        <LibraryToolbar
          id="scheduled-filters"
          filters={FILTERS.map(value => ({ value, label: t(`scheduledFilter_${value}`) }))}
          activeFilter={filter}
          onFilter={setFilter}
          query={query}
          onQueryChange={setQuery}
          viewMode={viewMode}
          onViewChange={history ? undefined : setViewMode}
          sortMode={sort}
          onSortChange={history ? undefined : setSort}
          onCreate={() => openEditor(null)}
          createDisabled={busy}
          labels={{
            filters: t('scheduledFilters'),
            search: t('scheduledSearch'),
            grid: t('scheduledGridView'),
            list: t('scheduledListView'),
            sort: t('scheduledSort'),
            next: t('scheduledSort_next'),
            recent: t('scheduledSort_recent'),
            title: t('scheduledSort_title'),
            create: t('scheduledCreate'),
          }}
        />

        <section className="mt-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="library-heading">
              <h1 className="text-[22px] font-semibold leading-8 text-(--text-primary)">{history ? t('scheduledRuns') : t('scheduledLibraryTitle')}</h1>
              <p className="text-[13px] tabular-nums text-(--text-muted)">{loading ? t('loading') : history ? t('scheduledRunCount').replace('{n}', String(runs.length)) : t('scheduledTaskCount').replace('{n}', String(tasks.length))}</p>
            </div>
            <div className="flex items-center gap-2 text-[12px] text-(--text-muted)">
              <span role="status" className="inline-flex items-center gap-1.5"><span aria-hidden="true" className={cn('size-1.5 rounded-full', data.worker.running ? 'bg-(--accent-green)' : 'bg-(--text-muted)')} />{t(data.worker.running ? 'scheduledWorkerActiveShort' : 'scheduledWorkerIdleShort')}</span>
              {!data.worker.running && workerNeeded && <Button variant="ghost" size="sm" disabled={busy} onClick={() => mutate(api.startScheduledWorker)}>{t('scheduledWorkerStart')}</Button>}
              <Popover>
                <PopoverTrigger asChild>
                  <button type="button" aria-label={t('scheduledHelp')} className="flex size-8 items-center justify-center rounded-full hover:bg-(--bg-hover) hover:text-(--text-primary)"><Info size={16} /></button>
                </PopoverTrigger>
                <PopoverContent align="end" className="max-w-[calc(100vw-2rem)] text-[12px] leading-6 text-(--text-secondary)">
                  <p className="font-medium text-(--text-primary)">{t('scheduledDescription')}</p>
                  <p className="mt-2">{t('scheduledBackgroundExplanation')}</p>
                  <p className="mt-2">{t('scheduledOfflineNote')}</p>
                </PopoverContent>
              </Popover>
            </div>
          </div>
          {error && editor === undefined && !selectedTask && <p role="alert" className="mt-5 rounded-xl bg-(--accent-red-bg) px-4 py-3 text-[12px] text-(--accent-red)">{error}</p>}
          {loading ? <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map(index => <Skeleton key={index} className="h-56 rounded-(--radius-dialog)" />)}</div>
            : history ? <div className="mt-6"><RunList runs={runs} onOpenSession={onOpenSession} /></div>
              : !tasks.length ? (
                <div className="mt-6 flex min-h-48 flex-col items-center justify-center px-6 py-8 text-center">
                  <Clock size={32} className="text-(--text-muted)" />
                  <h2 className="mt-3 text-[14px] font-medium text-(--text-secondary)">{query || filter !== 'all' ? t('scheduledNoResults') : t('scheduledEmpty')}</h2>
                  <p className="mt-2 max-w-md text-[12px] leading-6 text-(--text-muted)">{query || filter !== 'all' ? t('scheduledNoResultsHint') : t('scheduledEmptyHint')}</p>
                  {(query || filter !== 'all') && <Button variant="outline" className="mt-4 rounded-full" onClick={() => { setQuery(''); setFilter('all'); }}>{t('libraryResetFilters')}</Button>}
                </div>
              ) : (
                <div className="library-items" data-view={viewMode}>
                  {tasks.map(task => <TaskCard key={task.id} task={task} run={latest.get(task.id)} viewMode={viewMode} busy={busy} menuOpen={menuId === task.id} onMenuChange={setMenuId} onOpen={openTask} onEdit={openEditor} onToggle={toggle} onRun={runNow} onDelete={requestDelete} />)}
                </div>
              )}
        </section>
      </div>

      <Dialog open={editor !== undefined} onOpenChange={open => { if (!open && !busy) { setEditor(undefined); setError(''); } }}>
        <DialogContent className="library-dialog create-dialog task-editor-dialog p-0">
          <DialogHeader className="px-6" showCloseButton={!busy}><DialogTitle>{editor ? t('scheduledEdit') : t('scheduledCreate')}</DialogTitle></DialogHeader>
          {editor !== undefined && <TaskEditor workerRunning={data.worker.running} key={editor?.id || 'new'} task={editor} projectDir={projectDir} busy={busy} error={error} onSave={save} onCancel={() => { setEditor(undefined); setError(''); }} />}
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(selectedTask)} onOpenChange={open => { if (!open) { setSelectedId(''); setError(''); } }}>
        <DialogContent className="library-dialog flex max-h-[90dvh] flex-col overflow-hidden rounded-(--radius-dialog) p-0 sm:max-w-[800px]" onCloseAutoFocus={event => { if (editor !== undefined) event.preventDefault(); }}>
          <DialogHeader className="px-6"><DialogTitle className="line-clamp-2 break-words pr-2 text-[17px] leading-6">{selectedTask?.name}</DialogTitle><DialogDescription className="flex items-center gap-1.5"><FolderSimple size={13} className="shrink-0" /><span className="truncate" title={selectedTask?.projectDir}>{selectedTask?.projectDir}</span></DialogDescription></DialogHeader>
          {selectedTask && <TaskDetail key={selectedTask.id} task={selectedTask} recentRun={latest.get(selectedTask.id)} revision={revision} busy={busy} error={error} onOpenSession={onOpenSession} onRun={runNow} onToggle={toggle} onEdit={openEditor} />}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onOpenChange={open => { if (!open && !busy) { setPendingDelete(null); setError(''); } }}
        title={t('scheduledDeleteTitle')}
        description={<><span className="block">{pendingDelete?.name}</span>{error && <span role="alert" className="mt-2 block text-(--accent-red)">{error}</span>}</>}
        confirmLabel={t('delete')}
        loading={busy}
        onConfirm={async () => { if (await mutate(() => api.deleteScheduledTask(pendingDelete.id))) setPendingDelete(null); }}
      />
    </div>
  );
}
