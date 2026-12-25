import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { isSignedIn, localUsers, signIn, signOut } from './auth.js';
import Projects from './Projects.jsx';
import People from './People.jsx';
import { Notice, useAction } from './ui.jsx';

const INVITE_KEY = 'pending-invite';

// An invitation link looks like /#invite=TOKEN. The part after # is never sent to a
// server. Keep it for this tab, because signing in leaves the page.
function takeInvite() {
  const match = /^#invite=([A-Za-z0-9_-]{43})$/.exec(window.location.hash);
  if (match) {
    sessionStorage.setItem(INVITE_KEY, match[1]);
    window.history.replaceState(null, '', window.location.pathname);
  }
  return sessionStorage.getItem(INVITE_KEY);
}

export default function App() {
  const [invite, setInvite] = useState(takeInvite);
  const [state, setState] = useState({ status: 'loading' });
  const [current, setCurrent] = useState(null);

  const load = useCallback(async (openId) => {
    try {
      if (!await isSignedIn()) return setState({ status: 'signed-out' });
      const me = await api('GET', '/me');
      setState({ status: 'ready', ...me });
      setCurrent((old) => {
        const wanted = openId || old;
        return me.workspaces.some((w) => w.id === wanted) ? wanted : me.workspaces[0]?.id ?? null;
      });
    } catch (err) {
      setState(err.status === 401 ? { status: 'signed-out' } : { status: 'failed', message: err.message });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (state.status === 'loading') return <main className="center"><p role="status">Loading</p></main>;
  if (state.status === 'failed') {
    return (
      <main className="center">
        <Notice error={state.message} />
        <button onClick={() => load()}>Try again</button>
      </main>
    );
  }
  if (state.status === 'signed-out') return <SignIn invited={Boolean(invite)} />;

  const closeInvite = () => {
    sessionStorage.removeItem(INVITE_KEY);
    setInvite(null);
  };
  const workspace = state.workspaces.find((w) => w.id === current);
  return (
    <>
      <header>
        <strong>Workspaces</strong>
        {workspace && (
          <label className="picker">
            <span className="sr">Workspace</span>
            <select value={current} onChange={(e) => setCurrent(e.target.value)}>
              {state.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
        )}
        <span className="who">{state.user.email}</span>
        <button className="quiet" onClick={() => signOut()}>Sign out</button>
      </header>
      <main>
        {invite && <AcceptInvite token={invite} onClose={closeInvite} onJoined={(id) => { closeInvite(); load(id); }} />}
        {workspace
          ? <Workspace key={workspace.id} workspace={workspace} user={state.user} reload={load} />
          : <p className="empty">You are not in a workspace yet. Create one, or open an invitation link.</p>}
        <CreateWorkspace onCreated={load} open={!workspace} />
      </main>
    </>
  );
}

function SignIn({ invited }) {
  const { run, busy, error } = useAction();
  return (
    <main className="center">
      <h1>Workspaces</h1>
      <p>{invited ? 'Sign in with the email address that was invited.' : 'Sign in to see your workspaces.'}</p>
      <Notice error={error} />
      {localUsers.length
        ? localUsers.map((name) => <button key={name} onClick={() => signIn(name)}>Continue as {name}</button>)
        : <button disabled={busy} onClick={() => run(() => signIn())}>Sign in</button>}
    </main>
  );
}

function AcceptInvite({ token, onClose, onJoined }) {
  const { run, busy, error } = useAction();
  return (
    <section className="card">
      <h2>You have an invitation</h2>
      <Notice error={error && `${error}. The link may be used, expired or meant for another address.`} />
      <div className="row">
        <button disabled={busy} onClick={() => run(async () => onJoined((await api('POST', '/invitations/accept', { token })).id))}>
          Join the workspace
        </button>
        <button className="quiet" onClick={onClose}>Dismiss</button>
      </div>
    </section>
  );
}

function CreateWorkspace({ onCreated, open }) {
  const { run, busy, error } = useAction();
  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    run(async () => {
      const made = await api('POST', '/workspaces', { name: form.elements.name.value });
      form.reset();
      await onCreated(made.id);
    });
  }
  return (
    <details className="card" open={open}>
      <summary>New workspace</summary>
      <form onSubmit={submit} className="row">
        <label className="grow">Name<input name="name" required maxLength={100} autoComplete="off" /></label>
        <button disabled={busy}>Create</button>
      </form>
      <Notice error={error} />
    </details>
  );
}

function Workspace({ workspace, user, reload }) {
  const [tab, setTab] = useState('projects');
  return (
    <>
      <h1>{workspace.name}</h1>
      <p className="muted">Your role: {workspace.role}</p>
      <nav aria-label="Workspace">
        {[['projects', 'Projects'], ['people', 'People']].map(([id, label]) => (
          <button key={id} className="tab" aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>
        ))}
      </nav>
      {tab === 'projects'
        ? <Projects workspace={workspace} />
        : <People workspace={workspace} user={user} reload={reload} />}
    </>
  );
}
