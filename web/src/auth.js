// Who is signed in, and the token that goes with each API call.

// Local development only. Vite replaces import.meta.env.DEV with false in a build,
// so the built app always uses Catalyst Authentication.
const localMode = import.meta.env.DEV;
const LOCAL_KEY = 'local-user';
export const localUsers = localMode ? ['alice', 'bob', 'carol'] : [];

let sdk;
async function auth() {
  if (!sdk) {
    const { zcAuth } = await import('@zcatalyst/auth/web');
    await zcAuth.init(); // reads the project details from /__catalyst/sdk/init
    sdk = zcAuth;
  }
  return sdk;
}

export async function isSignedIn() {
  if (localMode) return Boolean(sessionStorage.getItem(LOCAL_KEY));
  try {
    return Boolean(await (await auth()).isUserAuthenticated());
  } catch (err) {
    if (['app/HTTP_ERROR_401', 'app/HTTP_ERROR_403'].includes(err.code)) return false;
    throw err;
  }
}

export async function signIn(localUser) {
  if (localMode) {
    sessionStorage.setItem(LOCAL_KEY, localUser);
    window.location.reload();
    return;
  }
  await (await auth()).hostedSignIn(`${window.location.origin}/`);
}

export async function signOut() {
  token = null;
  if (localMode) {
    sessionStorage.removeItem(LOCAL_KEY);
    window.location.reload();
    return;
  }
  await (await auth()).signOut('/');
}

// The function has its own domain, so the sign-in cookie doesn't reach it. A short-lived
// token does. Keep it in memory only, and share one request between parallel calls.
let token = null;
export async function authHeaders() {
  if (localMode) return { 'x-local-user': sessionStorage.getItem(LOCAL_KEY) || '' };
  if (!token || token.renewAt < Date.now()) {
    const entry = { renewAt: Infinity };
    entry.value = auth()
      .then((zcAuth) => zcAuth.generateAuthToken('functions'))
      .then((result) => {
        entry.renewAt = Date.now() + (result.expires_in_sec - 60) * 1000;
        return result.access_token;
      })
      .catch((err) => {
        if (token === entry) token = null;
        throw err;
      });
    token = entry;
  }
  return { Authorization: `Zoho-oauthtoken ${await token.value}` };
}
