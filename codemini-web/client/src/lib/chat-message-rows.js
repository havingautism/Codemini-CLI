export function reuseChatMessageRows(previous, messages, busy) {
  if (messages === previous || !busy || previous.length !== messages.length) return messages;

  const lastIndex = messages.length - 1;
  const last = messages[lastIndex];
  const previousLast = previous[lastIndex];
  // The last assistant row reads its current message separately. The list
  // still owns its identity and visibility, including any waiting placeholder.
  if (
    !last || last.role !== "general" || last.transientKey ||
    last.id !== previousLast?.id || last.role !== previousLast.role ||
    last.transientKey !== previousLast.transientKey
  ) return messages;

  for (let index = 0; index < lastIndex; index += 1) {
    if (previous[index] !== messages[index]) return messages;
  }
  return previous;
}
