/* 进程内会话表：无 db 注入时的回退（单测/旧门面）；3.0 组合根使用 session-store.js。 */
export const SESSION_COOKIE = 'cd_session';
export const SESSION_TTL = 7 * 24 * 3600 * 1000;
export const SESSION_MAX_AGE = Math.floor(SESSION_TTL / 1000);

export interface SessionRecord {
  expires: number;
}

export interface SessionStore {
  create(): string;
  get(token: unknown): SessionRecord | null;
  destroy(token: unknown): void;
  destroyAll(): void;
  prune(): number;
}

function lookup(
  sessions: Map<unknown, SessionRecord>,
  token: unknown,
  now: number,
): SessionRecord | null {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expires < now) {
    sessions.delete(token);
    return null;
  }
  session.expires = now + SESSION_TTL;
  return session;
}

export function createSessions({
  now = () => Date.now(),
  randomToken,
}: { now?: () => number; randomToken?: (bytes?: number) => string } = {}): SessionStore {
  const sessions: Map<unknown, SessionRecord> = new Map();
  return {
    create() {
      if (typeof randomToken !== 'function') {
        throw new TypeError('createSessions 需要 randomToken');
      }
      const token = randomToken(32);
      sessions.set(token, { expires: now() + SESSION_TTL });
      return token;
    },
    get: (token) => lookup(sessions, token, now()),
    destroy(token) {
      if (token) sessions.delete(token);
    },
    destroyAll() {
      sessions.clear();
    },
    prune() {
      const current = now();
      let removed = 0;
      for (const [token, session] of sessions) {
        if (session.expires < current) {
          sessions.delete(token);
          removed += 1;
        }
      }
      return removed;
    },
  };
}
