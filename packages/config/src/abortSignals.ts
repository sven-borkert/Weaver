const nothing = () => undefined;

/** `AbortSignal.any` without its leak: Node keeps a combined signal with a timeout, and all its reason can reach, until a listener is removed. */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  const signal = AbortSignal.any(signals);
  signal.addEventListener("abort", nothing);
  signal.removeEventListener("abort", nothing);
  return signal;
}
