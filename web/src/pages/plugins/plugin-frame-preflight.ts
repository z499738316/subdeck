export interface TokenState {
  token: string;
  expiresAt: string;
}

interface FramePreflightOptions {
  url: string;
  controller: AbortController;
  isActive: () => boolean;
  issue: () => Promise<unknown>;
  setSrc: (url: string) => void;
  setPreflightOk: (ok: boolean) => void;
  setFailed: (failed: boolean) => void;
}

async function runFramePreflight(options: FramePreflightOptions): Promise<void> {
  const { url, controller, isActive, issue, setSrc, setPreflightOk, setFailed } = options;
  const issued = await issue();
  if (!isActive() || !issued) return;
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!isActive()) return;
    if (!response.ok) {
      setFailed(true);
      return;
    }
    setSrc(url);
    setPreflightOk(true);
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return;
    if (isActive()) setFailed(true);
  }
}

export { runFramePreflight };
