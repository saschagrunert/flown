/**
 * Give the main thread back for a moment. A message rather than a timer:
 * timers are held back to once a second in a tab in the background, which
 * would stretch a long piece of work over minutes.
 */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}
