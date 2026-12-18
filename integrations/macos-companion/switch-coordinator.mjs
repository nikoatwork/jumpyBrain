import { randomInt, randomUUID } from 'node:crypto';

export class ControlError extends Error {
  constructor(code, message, status = 409) { super(message); this.code = code; this.status = status; }
}
const fail = (code, message, status) => { throw new ControlError(code, message, status); };
const validTab = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
// Why a tab could not confirm the save barrier. Fixed codes only; they are safe for
// diagnostics. A note title travels only to the native caller's dialog, never to logs.
export const BARRIER_REASONS = ['unsaved', 'drawing_unsaved', 'board_pending', 'action_busy', 'note_creating', 'note_loading', 'navigation_busy', 'reference_pending'];
export function barrierBlocker(input) {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const reason = BARRIER_REASONS.includes(value.reason) ? value.reason : 'unsaved';
  const title = typeof value.title === 'string' ? value.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) : '';
  const documentId = typeof value.documentId === 'string' && /^mem_[0-9a-f-]{36}$/.test(value.documentId) ? value.documentId : '';
  return { reason, ...(title ? { title } : {}), ...(documentId ? { documentId } : {}) };
}
// A refusal names every tab that held the barrier, so the app can say where to look.
function refusal(code, message, tabs) {
  const error = new ControlError(code, message);
  error.packet = { error: { code, message, details: { reason: tabs[0]?.reason ?? 'unsaved', tabs } } };
  error.details = error.packet.error.details;
  return error;
}

// One authority, no optimistic tab expiry. Anonymous request scopes pin their target.
export class SwitchCoordinator {
  generation = randomInt(1, 2 ** 47);
  tabs = new Map();
  retired = new Map();
  pending = null;
  inFlight = 0;
  closing = false;
  transitionListeners = new Set();
  onTransition(listener) { this.transitionListeners.add(listener); return () => this.transitionListeners.delete(listener); }
  notifyTransition() { for (const listener of this.transitionListeners) listener(); }
  constructor({ timeoutMs = 15000, onRefusal } = {}) { this.timeoutMs = timeoutMs; this.onRefusal = onRefusal; }
  // Reject a pending barrier once, reporting its reason (never content) to diagnostics.
  refuse(pending, error) {
    if (pending.refused) return;
    pending.refused = true;
    try { this.onRefusal?.({ shutdown: Boolean(pending.shutdown), reason: error.details?.reason ?? error.code }); } catch { /* Diagnostics never block the barrier. */ }
    pending.reject(error);
  }
  unresponsive(pending, message) {
    const waiting = [...this.tabs.values()].filter((tab) => tab.acknowledged !== pending.id);
    return refusal('save_timeout', message, (waiting.length ? waiting : [{}]).map(() => ({ reason: 'tab_unresponsive' })));
  }
  state() { return { generation: this.generation, phase: this.pending ? 'preparing' : 'idle', switchId: this.pending?.id ?? null }; }
  fence(generation) {
    if (generation !== this.generation || this.closing) fail('stale_generation', 'This tab belongs to an old brain session. Reopen from the companion menu.');
  }
  register(id, generation) {
    this.fence(generation);
    if (!validTab(id)) fail('invalid_tab', 'Invalid editor tab.', 400);
    if (!this.tabs.has(id) && this.tabs.size >= 128) fail('tab_limit', 'Close unused companion tabs before opening more.', 429);
    if (!this.tabs.has(id)) {
      if (this.pending?.committing) fail('switch_busy', 'Brain activation is in progress. Retry shortly.');
      this.tabs.set(id, { acknowledged: null });
    }
  }
  poll(id, generation) {
    // Only tabs that positively saved in this process may learn an activation
    // via their old generation. A restarted coordinator instead fences drafts.
    if (!this.closing && this.retired.get(generation)?.has(id)) return;
    this.fence(generation);
    if (!this.tabs.has(id)) fail('stale_generation', 'This editor tab is no longer registered.');
  }
  unregister(id, generation) {
    this.fence(generation);
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (this.pending && tab.acknowledged !== this.pending.id) this.refuse(this.pending, refusal('tab_left', 'A tab closed before confirming its save. Retry.', [{ reason: 'tab_left' }]));
    this.tabs.delete(id);
    this.check();
  }
  acknowledge(id, switchId, ok, blocker) {
    const pending = this.pending;
    if (!pending || pending.id !== switchId || pending.committing) fail('switch_expired', 'The switch is no longer waiting for saves.');
    const tab = this.tabs.get(id);
    if (!tab || typeof ok !== 'boolean') fail('invalid_ack', 'Invalid save acknowledgement.', 400);
    if (!ok) { this.refuse(pending, refusal('save_blocked', 'A tab has unsaved or unconfirmed work.', [barrierBlocker(blocker)])); return; }
    tab.acknowledged = switchId;
    this.check();
  }
  enter(generation, tabId, native = false) {
    this.fence(generation);
    if (!native) {
      this.poll(tabId, generation);
      if (this.pending && this.tabs.get(tabId).acknowledged === this.pending.id) fail('switch_busy', 'This tab has confirmed its save; wait for activation.');
    }
    if (this.pending?.committing || (native && this.pending)) fail('switch_busy', 'A brain switch is in progress.');
    this.inFlight++;
    let done = false;
    return () => { if (!done) { done = true; this.inFlight--; this.check(); } };
  }
  check() {
    const pending = this.pending;
    if (!pending || pending.committing || this.inFlight) return;
    if ([...this.tabs.values()].every((tab) => tab.acknowledged === pending.id)) {
      pending.committing = true; // Synchronous admission fence before persistence/activation awaits.
      pending.resolve();
    }
  }
  async switch(targetId, activate) {
    if (this.pending || this.closing) fail('switch_busy', 'Another switch or shutdown is in progress.');
    const pending = { id: randomUUID(), targetId, committing: false };
    const barrier = new Promise((resolve, reject) => { pending.resolve = resolve; pending.reject = reject; });
    this.pending = pending;
    this.notifyTransition();
    const timer = setTimeout(() => this.refuse(pending, this.unresponsive(pending, 'A tab did not confirm its save. Wake or close unused tabs, then retry.')), this.timeoutMs);
    try {
      this.check();
      await barrier;
      clearTimeout(timer);
      await activate();
      this.retired.set(this.generation, new Set(this.tabs.keys()));
      if (this.retired.size > 32) this.retired.delete(this.retired.keys().next().value);
      this.generation++;
      this.tabs.clear(); // Old generation can never dispatch on the new target.
    } finally {
      clearTimeout(timer);
      if (this.pending === pending) this.pending = null;
    }
  }
  // Reuse the editor's save/freeze protocol for app shutdown. Keep admission
  // fenced until the owner exits or cancels; never switch the selected brain.
  async prepareShutdown({ leaseMs = 30000 } = {}) {
    if (this.pending || this.closing) fail('switch_busy', 'Another switch or shutdown is in progress.');
    const pending = { id: randomUUID(), shutdown: true, committing: false };
    const barrier = new Promise((resolve, reject) => { pending.resolve = resolve; pending.reject = reject; });
    this.pending = pending;
    this.notifyTransition();
    const timer = setTimeout(() => this.refuse(pending, this.unresponsive(pending, 'An editor did not confirm its save.')), this.timeoutMs);
    try {
      this.check();
      await barrier;
      pending.lease = setTimeout(() => this.cancelShutdown(pending.id), leaseMs);
      pending.lease.unref?.();
      return pending.id;
    } catch (error) {
      if (this.pending === pending) this.pending = null;
      throw error;
    } finally { clearTimeout(timer); }
  }
  // "Quit anyway": the owner already preserved what it could. Close admission without a
  // barrier; an in-flight switch or shutdown preparation is refused, never committed.
  forceShutdown() {
    const pending = this.pending;
    this.closing = true;
    this.notifyTransition();
    if (!pending) return;
    clearTimeout(pending.lease);
    if (!pending.committing) pending.reject(new ControlError('shutting_down', 'The app is quitting.', 503));
    if (pending.shutdown) this.pending = null;
  }
  cancelShutdown(id) {
    if (!this.pending?.shutdown || this.pending.id !== id) return;
    clearTimeout(this.pending.lease);
    this.pending.reject(new ControlError('shutdown_cancelled', 'Shutdown cancelled.'));
    this.closing = false;
    this.pending = null;
  }
  commitShutdown(id) {
    if (!this.pending?.shutdown || this.pending.id !== id || !this.pending.committing) {
      fail('shutdown_expired', 'Shutdown preparation expired. The app is still running; retry Quit.');
    }
    clearTimeout(this.pending.lease);
    this.closing = true;
  }
  close() {
    this.closing = true;
    this.notifyTransition();
    clearTimeout(this.pending?.lease);
    this.pending?.reject(new ControlError('shutting_down', 'The companion is shutting down.', 503));
  }
}
