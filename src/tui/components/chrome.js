import { SelectList, matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';

import { bold, color, sealAnsi, selectTheme, TEXT_FG } from '../theme.js';
import { oneLine } from './messages.js';
import { createTuiCopy } from '../copy.js';
import {
  formatCrewProgressLine,
  listCrewDockItems,
  shouldShowCrewProgressDock,
} from '../../core/crew-progress.js';

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const LIVE_STATES = new Set(['thinking', 'generating', 'tool', 'sending', 'stopping']);

function fill(text, width, background = color.surfaceBg, padding = 1) {
  const safe = truncateToWidth(sealAnsi(text), Math.max(1, width - padding * 2), '…');
  return background(`${TEXT_FG}${' '.repeat(padding)}${safe}${' '.repeat(Math.max(0, width - visibleWidth(safe) - padding * 2))}${' '.repeat(padding)}`);
}

function joinSides(left, right, width) {
  const safeRight = truncateToWidth(right, Math.max(0, width - 2), '…');
  const safeLeft = truncateToWidth(left, Math.max(0, width - visibleWidth(safeRight) - 2), '…');
  return `${safeLeft}${' '.repeat(Math.max(2, width - visibleWidth(safeLeft) - visibleWidth(safeRight)))}${safeRight}`;
}

function modalFrame(lines, width) {
  const edge = (text) => color.overlayBg(color.border(text));
  return [
    edge(`╭${'─'.repeat(Math.max(0, width - 2))}╮`),
    ...lines.map((line) => `${edge('│')}${line}${edge('│')}`),
    edge(`╰${'─'.repeat(Math.max(0, width - 2))}╯`)
  ];
}

function executionMode(state) {
  return ['plan', 'code', 'coding', 'spec'].includes(String(state?.mode || '')) ? 'coding' : 'daily';
}

function contextMeter(pct, size = 8) {
  const bounded = Math.max(0, Math.min(100, Number(pct) || 0));
  const used = Math.round((bounded / 100) * size);
  const style = bounded >= 80 ? color.error : bounded >= 55 ? color.warning : color.success;
  return `${style('━'.repeat(used))}${color.dim('─'.repeat(size - used))}`;
}

export class TopBar {
  constructor({ version }) { this.version = version; }

  invalidate() {}

  render(width) {
    const logo = `${color.accent('◆')} ${bold(color.text('CODEMINI'))}`;
    const version = this.version ? color.dim(`v${this.version}`) : '';
    return [fill(joinSides(logo, version, width - 2), width, color.surfaceRaisedBg)];
  }
}

export class ActivityBar {
  constructor({ tui, copy }) {
    this.tui = tui;
    this.copy = copy;
    this.kind = 'idle';
    this.message = copy.ready;
    this.queueCount = 0;
    this.frame = 0;
    this.timer = null;
  }

  invalidate() {}

  set({ kind = 'idle', message = this.copy.ready, queueCount = 0 }) {
    this.kind = kind;
    this.message = message;
    this.queueCount = queueCount;
    if (LIVE_STATES.has(kind)) this.start();
    else this.stop();
    this.tui.requestRender();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.frame = (this.frame + 1) % SPINNER.length;
      this.tui.requestRender();
    }, 90);
    this.timer.unref?.();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  dispose() { this.stop(); }

  render(width) {
    const live = LIVE_STATES.has(this.kind);
    const dot = live ? color.purple(SPINNER[this.frame]) : this.kind === 'error' ? color.error('●') : color.dim('●');
    const queue = this.queueCount ? color.warning(`  ${this.copy.queued(this.queueCount)}`) : '';
    const left = `${dot} ${color.text(this.message)}${queue}`;
    const right = width >= 76 ? color.dim(this.copy.activityKeys) : '';
    return [fill(joinSides(left, right, width - 2), width, color.surfaceRaisedBg)];
  }
}

export class QueuePanel {
  constructor(copy) {
    this.copy = copy;
    this.items = [];
  }

  invalidate() {}
  setItems(items) { this.items = [...items]; }

  render(width) {
    if (!this.items.length) return [];
    const previews = this.items.slice(0, 2).map((item) => oneLine(item, 36)).join('  ·  ');
    const more = this.items.length > 2 ? `  +${this.items.length - 2}` : '';
    const hint = this.copy.queueJump ? `  ${color.dim(this.copy.queueJump)}` : '';
    return [fill(`${color.dim(this.copy.queueTitle)}  ${color.muted(previews)}${color.dim(more)}${hint}`, width, color.surfaceBg)];
  }
}

export class CrewProgressPanel {
  constructor({ runtime, copy }) {
    this.runtime = runtime;
    this.copy = copy;
  }

  invalidate() {}

  render(width) {
    const state = this.runtime.getRuntimeState?.() || {};
    if (!state.crewActive) return [];
    const workers = Array.isArray(state.crewWorkers) ? state.crewWorkers : [];
    const inFlightIds = Array.isArray(state.crewInFlightIds) ? state.crewInFlightIds : [];
    if (!shouldShowCrewProgressDock({ crewActive: true, workers, inFlightIds })) return [];
    const items = listCrewDockItems({ workers, inFlightIds });
    const labels = {
      running: this.copy.crewPhaseRunning,
      queued: this.copy.crewPhaseQueued,
      reviewing: this.copy.crewPhaseReviewing,
      awaiting_review: this.copy.crewPhaseAwaitingReview,
      ready: this.copy.crewPhaseReady,
      dirty: this.copy.crewPhaseDirty,
      merged: this.copy.crewPhaseMerged,
      merging: this.copy.crewPhaseMerging,
      failed: this.copy.crewPhaseFailed,
      cancelled: this.copy.crewPhaseCancelled,
      survey_done: this.copy.crewPhaseSurveyDone,
      idle: this.copy.crewPhaseIdle,
    };
    const line = formatCrewProgressLine(items, labels);
    if (!line) return [];
    return [fill(`${color.warning(this.copy.crewProgress)}  ${color.muted(line)}`, width, color.surfaceBg)];
  }
}

export class Footer {
  constructor({ runtime, model, sessionId, safeMode, copy = createTuiCopy() }) {
    this.copy = copy;
    this.runtime = runtime;
    this.model = model;
    this.sessionId = sessionId;
    this.safeMode = safeMode;
  }

  invalidate() {}

  render(width) {
    const state = this.runtime.getRuntimeState?.() || {};
    const mode = executionMode(state);
    const approval = String(state.approvalMode || (this.safeMode ? 'auto' : 'full_access'));
    const sandbox = String(state.sandboxMode || 'workspace-write');
    const shell = String(state.shell || 'bash').toUpperCase();
    const modeTag = state.crewActive
      ? `${color.warning('◆')} ${bold(color.warning('CREW'))}`
      : mode === 'coding'
        ? `${color.accent('◆')} ${bold(color.accent('CODE'))}`
        : `${color.cyan('◆')} ${bold(color.cyan('DAILY'))}`;
    const copy = this.copy;
    const approvalLabel = approval === 'auto' ? copy.approvalAutoReview : copy.settingValues[approval];
    const approvalColor = approval === 'auto' ? color.success : color.warning;
    const accessTag = approvalColor('● ' + approvalLabel);
    const sandboxUnavailable = state.sandboxAvailability?.confineAvailable === false && sandbox !== 'danger-full-access';
    const unavailableMark = sandboxUnavailable ? ` ${color.warning(this.copy.sandboxUnavailableTag || 'NO SANDBOX')}` : '';
    const sandboxTag = sandbox === 'danger-full-access'
      ? `${color.error('◇')} ${color.error(copy.settingValues['danger-full-access'])}`
      : sandbox === 'read-only'
        ? `${color.cyan('◇')} ${color.cyan('READ ONLY')}${unavailableMark}`
        : `${color.purple('◇')} ${color.purple('WORKSPACE')}${unavailableMark}`;
    const divider = color.dim('  │  ');
    const modelName = String(state.model || this.model || '-');
    const session = String(this.sessionId || state.sessionId || '').slice(-8);
    const pct = Number.isFinite(state.contextUsagePct) ? Math.round(state.contextUsagePct) : 0;
    const cwd = String(state.workspaceRoot || process.cwd());
    const tokenText = state.currentContextTokens && state.maxContextTokens
      ? `${Math.round(state.currentContextTokens / 1000)}k/${Math.round(state.maxContextTokens / 1000)}k`
      : `${pct}%`;
    const right = `${color.dim('CTX')} ${contextMeter(pct)} ${color.muted(tokenText)}`;
    const environment = [modeTag, accessTag, ...(width >= 72 ? [sandboxTag] : []), ...(width >= 96 ? [`${color.dim('›')} ${color.muted(shell)}`] : [])].join(divider);
    const identity = `${color.purple('◆')} ${color.text(modelName)}${width >= 68 && session ? `${divider}${color.dim('#')} ${color.muted(session)}` : ''}`;
    const location = `${color.dim('⌂')} ${color.muted(cwd)}`;
    return [
      fill(joinSides(environment, identity, width - 2), width, color.surfaceRaisedBg),
      fill(joinSides(location, right, width - 2), width, color.surfaceRaisedBg)
    ];
  }
}

// approval_mode=auto: show the LLM review that sent this call to a person.
function approvalReviewLine(request, copy, maxWidth) {
  const details = request?.approvalDetails || {};
  const evaluation = details.evaluation || request?.arguments?._evaluation || null;
  if (!evaluation) return '';
  if (evaluation.failed) return color.warning(oneLine(copy.approvalReviewFailed || 'LLM review failed', maxWidth));
  const risk = String(details.risk || evaluation.risk || '').toLowerCase();
  const label = copy.approvalRiskLevels?.[risk] || risk;
  const paint = risk === 'high' ? color.error : risk === 'medium' ? color.warning : color.success;
  const reason = [evaluation.description, evaluation.sideEffects && evaluation.sideEffects !== 'none' ? evaluation.sideEffects : '']
    .filter(Boolean).join(' · ');
  const text = oneLine(`${copy.approvalRisk || 'Risk'}: ${label}${reason ? ` · ${reason}` : ''}`, maxWidth);
  return paint(text);
}

export class ApprovalDialog {
  constructor(request, onDecision, copy) {
    this.request = request;
    this.copy = copy;
    const details = request?.approvalDetails;
    const canRemember = details?.permission?.saves?.length !== 0
      && !details?.sandboxRequestedMode && !details?.networkRequested && !details?.outsideWorkspaceMutation;
    this.list = new SelectList([
      { value: 'once', label: copy.approve, description: copy.approveDescription },
      ...(canRemember ? [{ value: 'always', label: copy.approveAlways,
        description: details?.permission?.saves?.join(' · ') || copy.approveAlwaysDescription }] : []),
      { value: 'reject', label: copy.reject, description: copy.rejectDescription }
    ], 3, selectTheme);
    this.list.onSelect = (item) => onDecision(item.value);
    this.list.onCancel = () => onDecision('reject');
  }

  invalidate() { this.list.invalidate(); }
  handleInput(data) { this.list.handleInput(data); }

  render(width) {
    const innerWidth = Math.max(1, width - 2);
    const title = bold(color.warning(this.copy.approvalTitle));
    const tool = this.request?.displayName || this.request?.name || this.request?.toolName || '';
    const args = this.request?.arguments || {};
    const details = this.request?.approvalDetails || {};
    const scope = [details.sandboxRequestedMode, details.networkRequested && this.copy.approvalNetwork,
      details.justification || details.policyBlock?.reason].filter(Boolean).join(' · ');
    const detail = oneLine(
      args.command || args.path || args.file_path || this.request?.command || this.request?.path
        || details.permission?.resources?.join(', ') || this.request?.summary || this.request?.description,
      Math.max(20, innerWidth - 4)
    );
    const question = detail || this.copy.approvalQuestion;
    const review = approvalReviewLine(this.request, this.copy, Math.max(20, innerWidth - 4));
    return modalFrame([
      fill(`${title}${tool ? `  ${color.muted(tool)}` : ''}`, innerWidth, color.overlayBg),
      fill(color.text(question), innerWidth, color.overlayBg),
      ...(scope ? [fill(color.warning(oneLine(scope, innerWidth - 4)), innerWidth, color.overlayBg)] : []),
      ...(review ? [fill(review, innerWidth, color.overlayBg)] : []),
      color.overlayBg(' '.repeat(innerWidth)),
      ...this.list.render(innerWidth).map((line) => fill(line, innerWidth, color.overlayBg, 0))
    ], width);
  }
}

export class SessionPicker {
  constructor(sessions, { copy, currentSessionId, onSelect, onCancel }) {
    this.copy = copy;
    this.sessions = sessions;
    this.currentSessionId = currentSessionId;
    this.onSelect = onSelect;
    this.onCancel = onCancel;
    this.group = null;
    this.groups = this.createGroups();
    this.showGroups();
  }

  createGroups() {
    const groups = [];
    const general = this.sessions.filter((session) => session.isGeneral === true);
    if (general.length) groups.push({ key: 'general', label: this.copy.generalChat, icon: '💬', sessions: general });
    const projects = new Map();
    for (const session of this.sessions.filter((entry) => entry.isGeneral !== true)) {
      const key = String(session.projectKey || session.projectDir || 'unknown');
      if (!projects.has(key)) projects.set(key, []);
      projects.get(key).push(session);
    }
    for (const [key, sessions] of projects) {
      const label = key === 'unknown'
        ? this.copy.unknownProject
        : key.split(/[\\/]/).filter(Boolean).at(-1) || key;
      groups.push({ key: `project:${key}`, label, icon: '▣', path: key, sessions });
    }
    return groups;
  }

  showGroups() {
    this.group = null;
    const items = this.groups.map((group) => ({
      value: group.key,
      label: `${group.sessions.some((session) => session.id === this.currentSessionId) ? '● ' : ''}${group.icon} ${group.label}`,
      description: group.path || this.copy.sessionCount(group.sessions.length)
    }));
    this.list = items.length ? new SelectList(items, Math.min(10, items.length), selectTheme) : null;
    if (this.list) {
      this.list.onSelect = (item) => this.showSessions(this.groups.find((group) => group.key === item.value));
      this.list.onCancel = this.onCancel;
    }
  }

  showSessions(group) {
    if (!group) return;
    this.group = group;
    const items = group.sessions.map((session) => ({
      value: session.id,
      label: `${session.id === this.currentSessionId ? '● ' : ''}${session.title || session.id}`,
      description: `${session.messageCount || 0} ${this.copy.messages}${session.preview ? ` · ${oneLine(session.preview, 44)}` : ''}`
    }));
    this.list = items.length ? new SelectList(items, Math.min(10, items.length), selectTheme) : null;
    if (this.list) {
      this.list.onSelect = (item) => this.onSelect(item.value);
      this.list.onCancel = () => this.back();
    }
  }

  back() {
    if (!this.group) return false;
    this.showGroups();
    return true;
  }

  invalidate() { this.list?.invalidate(); }
  handleInput(data) {
    if (this.list) this.list.handleInput(data);
    else if (matchesKey(data, 'escape') || matchesKey(data, 'return') || matchesKey(data, 'ctrl+g')) this.onCancel();
  }

  render(width) {
    const innerWidth = Math.max(1, width - 2);
    return modalFrame([
      fill(bold(color.accent(this.group ? `${this.copy.sessionHistory}  ›  ${this.group.label}` : this.copy.sessionHistory)), innerWidth, color.overlayBg),
      fill(color.dim(this.group ? this.copy.historyBack : this.copy.chooseSessionGroup), innerWidth, color.overlayBg),
      ...(this.list
        ? this.list.render(innerWidth).map((line) => fill(line, innerWidth, color.overlayBg, 0))
        : [fill(color.muted(this.copy.noSessions), innerWidth, color.overlayBg), fill(color.dim(this.copy.helpClose), innerWidth, color.overlayBg)])
    ], width);
  }
}

export class SettingsDialog {
  constructor({ copy, values, souls = [], onChange, onClose }) {
    this.copy = copy;
    this.index = 0;
    this.values = { ...values, jevKey: '' };
    this.jevHasKey = values.jevHasKey === true;
    this.souls = souls;
    this.onChange = onChange;
    this.onClose = onClose;
  }

  invalidate() {}

  get fields() {
    const category = this.values.mode === 'daily' ? 'daily' : 'coding';
    const souls = this.souls.filter((soul) => soul.category === category).map((soul) => soul.name);
    return [
      { key: 'mode', label: `🧭 ${this.copy.settingMode}`, options: ['coding', 'daily', 'crew'] },
      { key: 'reasoning', label: `🧠 ${this.copy.settingReasoning}`, options: ['off', 'auto', 'low', 'medium', 'high', 'xhigh', 'max'] },
      { key: 'approval', label: `✅ ${this.copy.settingApproval}`, options: ['review', 'auto', 'full_access'] },
      {
        key: 'sandbox',
        label: `🔒 ${this.copy.settingSandbox}`,
        options: ['read-only', 'workspace-write', 'danger-full-access'].filter((option) =>
          option === 'danger-full-access'
          || (this.values.sandboxAvailability?.confineAvailable !== false
            && (option !== 'workspace-write' || this.values.sandbox !== 'danger-full-access'))),
        blocked: this.values.sandboxAvailability?.confineAvailable === false
          ? ['read-only', 'workspace-write']
          : [],
      },
      { key: 'jev', label: `⚡ ${this.copy.settingJev}`, options: ['off', 'on'] },
      { key: 'jevKey', label: `🔑 ${this.copy.settingJevKey}`, text: true },
      { key: 'soul', label: `🎭 ${this.copy.settingSoul}`, options: souls.length ? souls : [this.values.soul || '-'] }
    ];
  }

  change(direction = 1) {
    const field = this.fields[this.index];
    const blocked = new Set(field.blocked || []);
    const options = field.options;
    let index = options.indexOf(this.values[field.key]);
    let next = options[Math.max(0, index)];
    for (let step = 0; step < options.length; step += 1) {
      index = (Math.max(-1, index) + direction + options.length) % options.length;
      next = options[index];
      if (!blocked.has(next)) break;
    }
    if (blocked.has(next)) return;
    this.values[field.key] = next;
    if (field.key === 'mode') {
      const category = next === 'daily' ? 'daily' : 'coding';
      this.values.soul = this.souls.find((soul) => soul.category === category && soul.active)?.name
        || this.souls.find((soul) => soul.category === category)?.name
        || '-';
    }
    void Promise.resolve(this.onChange(field.key, next)).catch(() => {});
  }

  handleInput(data) {
    const field = this.fields[this.index];
    if (field?.text) {
      if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+g')) return this.onClose();
      if (matchesKey(data, 'up') || matchesKey(data, 'shift+tab')) {
        this.index = (this.index + this.fields.length - 1) % this.fields.length;
        return;
      }
      if (matchesKey(data, 'down') || matchesKey(data, 'tab')) {
        this.index = (this.index + 1) % this.fields.length;
        return;
      }
      if (matchesKey(data, 'return')) {
        const draft = String(this.values.jevKey || '').trim();
        if (!draft) return;
        this.jevHasKey = true;
        this.values.jevKey = '';
        void Promise.resolve(this.onChange('jevKey', draft)).catch(() => {});
        return;
      }
      if (matchesKey(data, 'backspace') || data === '\x7f' || data === '\b') {
        this.values.jevKey = String(this.values.jevKey || '').slice(0, -1);
        return;
      }
      if (typeof data === 'string' && data.length === 1 && data >= ' ') {
        this.values.jevKey = `${this.values.jevKey || ''}${data}`;
      }
      return;
    }
    if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+g')) return this.onClose();
    const count = this.fields.length;
    if (matchesKey(data, 'up') || matchesKey(data, 'shift+tab')) this.index = (this.index + count - 1) % count;
    else if (matchesKey(data, 'down') || matchesKey(data, 'tab')) this.index = (this.index + 1) % count;
    else if (matchesKey(data, 'left')) this.change(-1);
    else if (matchesKey(data, 'right') || matchesKey(data, 'return') || matchesKey(data, 'space')) this.change(1);
  }

  render(width) {
    const innerWidth = Math.max(1, width - 2);
    const rows = this.fields.map((field) => {
      const draft = String(this.values.jevKey || '');
      const value = field.text
        ? (draft ? '•'.repeat(Math.min(draft.length, 12)) : (this.jevHasKey ? this.copy.settingJevKeySet : this.copy.settingJevKeyEmpty))
        : ((field.key === 'approval' && this.values.approval === 'auto' ? this.copy.approvalAutoReview : this.copy.settingValues[this.values[field.key]]) || this.values[field.key]);
      const blocked = new Set(field.blocked || []);
      const unavailable = blocked.has(this.values[field.key]);
      const shown = unavailable ? `${value} · ${this.copy.sandboxUnavailableTag || 'NO SANDBOX'}` : value;
      return joinSides(field.label, shown, innerWidth - 4);
    });
    const sandboxHint = this.values.sandboxAvailability?.hostFallback
      ? this.copy.sandboxHostFallbackHint
      : this.values.sandboxAvailability?.confineAvailable === false ? this.copy.sandboxUnavailableHint : '';
    return modalFrame([
      fill(bold(color.accent(this.copy.startupSettings)), innerWidth, color.overlayBg),
      color.overlayBg(' '.repeat(innerWidth)),
      ...rows.map((text, index) => fill(index === this.index ? color.selectionBg(bold(color.text(`› ${text}`))) : `  ${color.muted(text)}`, innerWidth, color.overlayBg)),
      color.overlayBg(' '.repeat(innerWidth)),
      ...(this.values.approval === 'full_access' ? [fill(color.dim(truncateToWidth(this.copy.approvalNoReviewHint, innerWidth, '…')), innerWidth, color.overlayBg)] : []),
      ...(sandboxHint ? [fill(color.warning(truncateToWidth(sandboxHint, innerWidth, '…')), innerWidth, color.overlayBg)] : []),
      fill(color.dim(this.copy.settingsClose), innerWidth, color.overlayBg)
    ], width);
  }
}

export class HelpDialog {
  constructor({ copy, onClose }) {
    this.copy = copy;
    this.onClose = onClose;
  }

  invalidate() {}

  handleInput(data) {
    if (matchesKey(data, 'escape') || matchesKey(data, 'return') || matchesKey(data, 'ctrl+g')) this.onClose();
  }

  render(width) {
    const innerWidth = Math.max(1, width - 2);
    const rows = this.copy.shortcutRows;
    const lines = [fill(bold(color.accent(this.copy.helpTitle)), innerWidth, color.overlayBg)];
    for (const [key, description] of rows) {
      lines.push(fill(joinSides(color.text(key), color.muted(description), innerWidth - 2), innerWidth, color.overlayBg));
    }
    lines.push(fill(color.dim(this.copy.helpClose), innerWidth, color.overlayBg));
    return modalFrame(lines, width);
  }
}
