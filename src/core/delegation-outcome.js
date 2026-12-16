// A checkpoint ends the current run, not necessarily the task.
export function delegationStopFields(result) {
  const reason = String(result?.stopReason || (result?.doomLoop ? 'doom_loop' : result?.checkpoint ? 'checkpoint' : '')).trim();
  return reason ? { stopReason: reason } : {};
}

// Capture a terminal model timeout in the child runner so its session's
// existing messages and tool results can still be returned to the parent.
export function settleDelegationTimeout(error, signal) {
  if (!signal?.aborted && (error?.code === 'MODEL_REQUEST_TIMEOUT' || error?.name === 'TimeoutError')) {
    return { stopReason: 'timeout', text: error.message || 'Model request timed out.' };
  }
  throw error;
}
