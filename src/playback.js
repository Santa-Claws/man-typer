export async function playTypingPlan(plan, target, signal) {
  for (const action of plan) {
    if (signal.aborted) return;
    switch (action.type) {
      case 'insert':
        await target.insert(action.text);
        break;
      case 'backspace':
        await target.backspace(action.count, signal);
        break;
      case 'pause':
        await wait(action.durationMs, signal);
        break;
      default:
        throw new TypeError('Unknown typing action');
    }
  }
}

export function wait(milliseconds, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener('abort', finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
  });
}
