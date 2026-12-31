/**
 * Staff logins kept by Supabase. A login ID such as "ravi" is stored as an
 * email address Supabase accepts; nobody ever receives mail at it.
 *
 * Invariants:
 *  - The anon key alone opens nothing (see saba-setup.sql). Every read and
 *    write goes with a signed-in person's token.
 *  - A person's role comes from saba_staff, which only the Admin can change,
 *    never from records another device sent.
 *  - Passwords are sent to Supabase and nowhere else, and never stored here.
 */
import { refuse } from './unit.js';

const TIMEOUT = 15_000;
export const LOGIN_DOMAIN = 'staff.saba-pos.app';
export const MIN_PASSWORD = 6;

/** "Ravi" and "ravi" are one login. A full email address is used as it is. */
export function loginEmail(login) {
  const id = String(login ?? '').trim().toLowerCase();
  if (!id) refuse('Enter your login ID.');
  if (id.includes('@')) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id)) refuse('Check the login ID.');
    return id;
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,30}$/.test(id)) {
    refuse('A login ID is 2 to 31 letters or numbers, such as ravi or captain1. Dots, dashes and underscores are allowed.');
  }
  return `${id}@${LOGIN_DOMAIN}`;
}

export const loginOf = (email) => String(email || '').replace(`@${LOGIN_DOMAIN}`, '');

export function checkPassword(password) {
  if (String(password ?? '').length < MIN_PASSWORD) refuse(`A password needs at least ${MIN_PASSWORD} characters.`);
  return String(password);
}

const readSession = (data, now) => ({
  access: data.access_token,
  refresh: data.refresh_token,
  expires: now + Number(data.expires_in || 3600) * 1000,
  userId: data.user?.id,
});

/** Talks to one Supabase project. `now` is the till's clock, for tests. */
export function createAccounts({ url, key, fetch = globalThis.fetch, now = Date.now }) {
  async function call(path, { method = 'GET', body, token, timeout = TIMEOUT, headers = {} } = {}) {
    const stop = new AbortController();
    const alarm = setTimeout(() => stop.abort(), timeout);
    try {
      const response = await fetch(`${url}${path}`, {
        method, signal: stop.signal, redirect: 'error',
        headers: {
          apikey: key, authorization: `Bearer ${token || key}`, 'content-type': 'application/json', ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const raw = await response.text();
      let data = null;
      try { data = raw ? JSON.parse(raw) : null; } catch { /* not JSON */ }
      return { ok: response.ok, status: response.status, data };
    } catch (error) {
      return { ok: false, status: 0, data: null, offline: error.name !== 'AbortError', slow: error.name === 'AbortError' };
    } finally {
      clearTimeout(alarm);
    }
  }

  function fail(answer, fallback) {
    if (answer.status === 0) {
      refuse(answer.slow ? 'The restaurant database took too long to answer. Try again.'
        : 'The restaurant database could not be reached. Check the internet connection.', { code: 'OFFLINE' });
    }
    const said = `${answer.data?.msg || answer.data?.message || answer.data?.error_description || ''}`;
    if (/invalid login credentials/i.test(said)) refuse('That login ID or password is not right.', { code: 'BAD_LOGIN', status: 401 });
    if (/email not confirmed/i.test(said)) {
      refuse('Supabase is asking for email confirmation. In Supabase, turn off Authentication > Email > Confirm email, then try again.', { code: 'CLOUD' });
    }
    if (/already registered|already exists/i.test(said)) refuse('That login ID is already taken. Choose another.', { code: 'CLOUD' });
    if (/setup code is not right/i.test(said)) refuse('That setup code is not right. It is shown under the setup SQL after you run it.', { code: 'CLOUD' });
    if (/already set up/i.test(said)) refuse('This restaurant is already set up. Sign in instead.', { code: 'CLOUD' });
    if (/at least one active admin/i.test(said)) refuse('At least one active Admin is needed, or nobody could manage the staff.', { code: 'CLOUD' });
    if (answer.status === 429) refuse('Too many attempts. Wait a minute and try again.', { code: 'LOCKED', status: 429 });
    if (answer.data?.code === 'PGRST202' || answer.data?.code === 'PGRST205' || answer.data?.code === '42P01') {
      refuse('The restaurant database is not set up yet. Run the setup SQL in Supabase.', { code: 'CLOUD' });
    }
    refuse(fallback + (said ? ` (${said})` : ''), { code: 'CLOUD' });
  }

  const rest = (path, options) => call(`/rest/v1/${path}`, options);

  const api = {
    url, key,

    async signIn(login, password) {
      const answer = await call('/auth/v1/token?grant_type=password', {
        method: 'POST', body: { email: loginEmail(login), password: String(password ?? '') },
      });
      if (!answer.ok) fail(answer, 'Could not sign in.');
      return readSession(answer.data, now());
    },

    /** Never throws; null means the person has to sign in again. */
    async refresh(session) {
      if (!session?.refresh) return null;
      const answer = await call('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: session.refresh },
      });
      return answer.ok ? readSession(answer.data, now()) : null;
    },

    /** Makes a login. It returns the new person's Supabase id; their session is thrown away. */
    async signUp(login, password) {
      const answer = await call('/auth/v1/signup', {
        method: 'POST', body: { email: loginEmail(login), password: checkPassword(password) },
      });
      if (!answer.ok) fail(answer, 'Could not make the login.');
      const id = answer.data?.user?.id || answer.data?.id;
      // Supabase hides an existing address behind a user with no identities.
      if (answer.data?.user?.identities?.length === 0 || answer.data?.identities?.length === 0) {
        refuse('That login ID is already taken. Choose another.', { code: 'CLOUD' });
      }
      if (!id) refuse('Supabase did not make the login. Try again.', { code: 'CLOUD' });
      if (!answer.data.access_token) {
        refuse('Supabase is asking for email confirmation. In Supabase, turn off Authentication > Email > Confirm email, then make the login again.', { code: 'CLOUD' });
      }
      return { id, session: readSession(answer.data, now()) };
    },

    async changePassword(session, password) {
      const answer = await call('/auth/v1/user', { method: 'PUT', token: session.access, body: { password: checkPassword(password) } });
      if (!answer.ok) fail(answer, 'Could not change the password.');
    },

    async isStarted() {
      const answer = await rest('rpc/saba_is_started', { method: 'POST', body: {} });
      if (!answer.ok) fail(answer, 'Could not reach the restaurant database.');
      return answer.data === true;
    },

    async start(session, { login, name, code }) {
      const answer = await rest('rpc/saba_start', {
        method: 'POST', token: session.access, body: { p_login: login, p_name: name, p_code: code },
      });
      if (!answer.ok) fail(answer, 'Could not set up the restaurant.');
    },

    /** The signed-in person's own staff row, or null if they are not staff. */
    async me(session) {
      const answer = await rest(`saba_staff?select=*&user_id=eq.${encodeURIComponent(session.userId)}`, { token: session.access });
      if (!answer.ok) fail(answer, 'Could not check this login.');
      const [row] = answer.data || [];
      return row?.active ? row : null;
    },

    /** Every login. Only the Admin can see them all. */
    async staff(session) {
      const answer = await rest('saba_staff?select=*&order=name.asc', { token: session.access });
      if (!answer.ok) fail(answer, 'Could not load the logins.');
      return answer.data || [];
    },

    async addStaff(session, row) {
      const answer = await rest('saba_staff', {
        method: 'POST', token: session.access, body: row, headers: { prefer: 'return=representation' },
      });
      if (!answer.ok || !answer.data?.length) fail(answer, 'Could not save the login.');
    },

    async updateStaff(session, userId, changes) {
      const answer = await rest(`saba_staff?user_id=eq.${encodeURIComponent(userId)}`, {
        method: 'PATCH', token: session.access, body: changes, headers: { prefer: 'return=representation' },
      });
      if (!answer.ok || !answer.data?.length) fail(answer, 'Could not save the login.');
    },

    async setPassword(session, userId, password) {
      const answer = await rest('rpc/saba_set_password', {
        method: 'POST', token: session.access, body: { p_user: userId, p_password: checkPassword(password) },
      });
      if (!answer.ok) fail(answer, 'Could not set the password.');
    },
  };
  return api;
}
