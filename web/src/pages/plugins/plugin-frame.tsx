import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import {
  PLUGIN_IFRAME_SANDBOX,
  buildPluginUiUrl,
  generateHandshakeNonce,
  initMessage,
  normalizeBasePath,
  parsePluginMessage,
  isTrustedPluginMessageEvent,
  themeMessage,
  tokenMessage,
} from '@/lib/plugin-iframe';
import { PluginFrameFailed } from './plugin-page-states';
import { runFramePreflight, type TokenState } from './plugin-frame-preflight';

function langOfDocument(): string {
  if (typeof document === 'undefined') return 'zh-CN';
  return document.documentElement.lang || 'zh-CN';
}

function sendToFrame(frame: HTMLIFrameElement | null, message: unknown): void {
  try {
    frame?.contentWindow?.postMessage(message, '*');
  } catch {
    /* iframe 已卸载 */
  }
}

interface FrameSession {
  nonce: string;
  sessionKey: string | null;
  done: boolean;
  loaded: boolean;
  locked: boolean;
  loads: number;
}

function freshSession(): FrameSession {
  return { nonce: '', sessionKey: null, done: false, loaded: false, locked: false, loads: 0 };
}

export interface PluginFrameProps {
  pluginId: string;
  pluginName: string;
  uiEntry: string;
  theme: 'dark' | 'light';
  onNotReady: () => void;
}

function useFrameToken(pluginId: string, onNotReady: () => void) {
  const [token, setToken] = useState<TokenState | null>(null);
  const [error, setError] = useState(false);
  const issue = useCallback(async () => {
    try {
      const response = await api.pluginHostUiToken(pluginId);
      setToken(response.data);
      setError(false);
      return response.data;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onNotReady();
        return null;
      }
      setError(true);
      return null;
    }
  }, [pluginId, onNotReady]);
  return { token, error, issue, clear: () => setToken(null) };
}

function useFramePreflight(params: {
  pluginId: string;
  uiEntry: string;
  theme: 'dark' | 'light';
  basePath: string;
  token: ReturnType<typeof useFrameToken>;
  tokenRef: RefObject<TokenState | null>;
  sessionRef: RefObject<FrameSession>;
  setHandshaken: (value: boolean) => void;
}) {
  const { pluginId, uiEntry, theme, basePath, token, tokenRef, sessionRef, setHandshaken } = params;
  const [attempt, setAttempt] = useState(0);
  const [src, setSrc] = useState('');
  const [preflightOk, setPreflightOk] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setLoaded(false);
    setFailed(false);
    setPreflightOk(false);
    setSrc('');
    setHandshaken(false);
    token.clear();
    const session = sessionRef.current;
    session.nonce = generateHandshakeNonce();
    session.sessionKey = null;
    session.done = false;
    session.loaded = false;
    session.locked = false;
    session.loads = 0;
    const url = buildPluginUiUrl({
      basePath,
      pluginId,
      entry: uiEntry,
      theme,
      lang: langOfDocument(),
      nonce: session.nonce,
    });
    const controller = new AbortController();
    void runFramePreflight({
      url,
      controller,
      isActive: () => active,
      issue: token.issue,
      setSrc,
      setPreflightOk,
      setFailed,
    });
    return () => {
      active = false;
      controller.abort();
      tokenRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每次重试/插件/入口变化重建
  }, [pluginId, uiEntry, attempt]);
  return { attempt, setAttempt, src, preflightOk, loaded, setLoaded, failed, setFailed };
}

function useFrameMessenger(
  frameRef: RefObject<HTMLIFrameElement | null>,
  pluginId: string,
  basePath: string,
) {
  const sendInitAndTheme = useCallback(
    (sessionKey: string) => {
      const frame = frameRef.current;
      const currentTheme = (
        document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
      ) as 'dark' | 'light';
      sendToFrame(
        frame,
        initMessage({
          theme: currentTheme,
          lang: langOfDocument(),
          pluginId,
          basePath,
          embedded: true,
          sessionKey,
        }),
      );
      sendToFrame(frame, themeMessage(currentTheme));
    },
    [basePath, pluginId, frameRef],
  );
  return { sendInitAndTheme };
}

interface FrameMessageEnv {
  frameRef: RefObject<HTMLIFrameElement | null>;
  tokenRef: RefObject<TokenState | null>;
  token: ReturnType<typeof useFrameToken>;
  sessionRef: RefObject<FrameSession>;
  setHandshaken: (value: boolean) => void;
  messenger: ReturnType<typeof useFrameMessenger>;
}

async function handleFrameMessage(event: MessageEvent, env: FrameMessageEnv): Promise<void> {
  const { frameRef, tokenRef, token, sessionRef, setHandshaken, messenger } = env;
  const frame = frameRef.current;
  if (!frame || !isTrustedPluginMessageEvent(event, frame.contentWindow)) return;
  const parsed = parsePluginMessage(event.data);
  if (!parsed) return;
  const session = sessionRef.current;
  if (session.locked) return;
  if (parsed.type === 'subdeck:ready') {
    if (session.done || !session.loaded) return;
    if (!session.nonce || parsed.nonce !== session.nonce) return;
    const sessionKey = generateHandshakeNonce();
    session.sessionKey = sessionKey;
    session.done = true;
    setHandshaken(true);
    messenger.sendInitAndTheme(sessionKey);
    return;
  }
  if (
    !session.done ||
    !session.loaded ||
    !session.sessionKey ||
    parsed.nonce !== session.nonce ||
    parsed.sessionKey !== session.sessionKey
  ) {
    return;
  }
  if (parsed.type === 'subdeck:theme-request') {
    sendToFrame(
      frameRef.current,
      themeMessage(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
    );
  } else if (parsed.type === 'subdeck:token-request') {
    const key = session.sessionKey;
    const issued = await token.issue();
    const current = sessionRef.current;
    if (
      !issued ||
      current.locked ||
      current.sessionKey !== key ||
      !current.done ||
      !current.loaded
    ) {
      return;
    }
    tokenRef.current = issued;
    sendToFrame(frameRef.current, tokenMessage(issued.token, issued.expiresAt));
  }
}

function useFrameMessages(
  frameRef: RefObject<HTMLIFrameElement | null>,
  tokenRef: RefObject<TokenState | null>,
  token: ReturnType<typeof useFrameToken>,
  sessionRef: RefObject<FrameSession>,
  setHandshaken: (value: boolean) => void,
  pluginId: string,
  messenger: ReturnType<typeof useFrameMessenger>,
) {
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      void handleFrameMessage(event, {
        frameRef,
        tokenRef,
        token,
        sessionRef,
        setHandshaken,
        messenger,
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- token.issue 稳定于插件 id
  }, [messenger, pluginId, sessionRef, setHandshaken, tokenRef, token]);
}

function useFrameEvents(
  frameRef: RefObject<HTMLIFrameElement | null>,
  theme: 'dark' | 'light',
  loaded: boolean,
  handshaken: boolean,
  sessionRef: RefObject<FrameSession>,
  preflightOk: boolean,
  setFailed: (next: boolean) => void,
) {
  useEffect(() => {
    if (!loaded || !handshaken || sessionRef.current.locked) return;
    sendToFrame(frameRef.current, themeMessage(theme));
  }, [theme, loaded, handshaken, frameRef, sessionRef]);
  useEffect(() => {
    if (!preflightOk) return;
    const timer = window.setTimeout(() => {
      if (!loaded && frameRef.current) setFailed(true);
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [preflightOk, loaded, frameRef, setFailed]);
}

function FrameBootStatus() {
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-muted"
    >
      <Loader2 aria-hidden className="size-5 animate-spin text-accent" />
      正在打开插件页面…
    </div>
  );
}

function FrameViewport({
  pluginId,
  pluginName,
  src,
  attempt,
  frameRef,
  loaded,
  onLoad,
  onError,
}: {
  pluginId: string;
  pluginName: string;
  src: string;
  attempt: number;
  frameRef: RefObject<HTMLIFrameElement | null>;
  loaded: boolean;
  onLoad: () => void;
  onError: () => void;
}) {
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border border-border-soft bg-surface-sunken">
      <iframe
        key={attempt}
        ref={frameRef}
        src={src}
        sandbox={PLUGIN_IFRAME_SANDBOX}
        title={`${pluginName} 页面`}
        referrerPolicy="no-referrer"
        data-testid={`plugin-frame-${pluginId}`}
        className="h-full w-full border-0 bg-bg"
        onLoad={onLoad}
        onError={onError}
      />
      {!loaded ? (
        <div
          role="status"
          className="absolute inset-0 flex items-center justify-center gap-2 bg-surface/80 text-body text-muted"
        >
          <Loader2 aria-hidden className="size-4 animate-spin text-accent" />
          正在加载插件页面…
        </div>
      ) : null}
    </div>
  );
}

function markFrameLoad(
  sessionRef: RefObject<FrameSession>,
  tokenRef: RefObject<TokenState | null>,
  setHandshaken: (value: boolean) => void,
  setLoaded: (value: boolean) => void,
): void {
  const session = sessionRef.current;
  session.loads += 1;
  if (session.loads === 1) {
    session.loaded = true;
  } else {
    session.locked = true;
    session.done = false;
    session.sessionKey = null;
    tokenRef.current = null;
    setHandshaken(false);
  }
  setLoaded(true);
}

export function PluginFrame({
  pluginId,
  pluginName,
  uiEntry,
  theme,
  onNotReady,
}: PluginFrameProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const tokenRef = useRef<TokenState | null>(null);
  const sessionRef = useRef<FrameSession>(freshSession());
  const [handshaken, setHandshaken] = useState(false);
  const token = useFrameToken(pluginId, onNotReady);
  const basePath = normalizeBasePath(import.meta.env.BASE_URL || '');
  useEffect(() => {
    tokenRef.current = token.token;
  }, [token.token]);
  const preflight = useFramePreflight({
    pluginId,
    uiEntry,
    theme,
    basePath,
    token,
    tokenRef,
    sessionRef,
    setHandshaken,
  });
  const messenger = useFrameMessenger(frameRef, pluginId, basePath);
  useFrameMessages(frameRef, tokenRef, token, sessionRef, setHandshaken, pluginId, messenger);
  useFrameEvents(
    frameRef,
    theme,
    preflight.loaded,
    handshaken,
    sessionRef,
    preflight.preflightOk,
    preflight.setFailed,
  );
  if (preflight.failed || token.error) {
    return <PluginFrameFailed onRetry={() => preflight.setAttempt((value) => value + 1)} />;
  }
  if (!preflight.preflightOk || !preflight.src || !token.token) return <FrameBootStatus />;
  return (
    <FrameViewport
      pluginId={pluginId}
      pluginName={pluginName}
      src={preflight.src}
      attempt={preflight.attempt}
      frameRef={frameRef}
      loaded={preflight.loaded}
      onLoad={() => markFrameLoad(sessionRef, tokenRef, setHandshaken, preflight.setLoaded)}
      onError={() => preflight.setFailed(true)}
    />
  );
}
