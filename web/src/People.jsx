import { useCallback, useState } from 'react';
import { api } from './api.js';
import { Notice, useAction, useLoad } from './ui.jsx';

export default function People({ workspace, user, reload }) {
  const base = `/workspaces/${workspace.id}`;
  const isOwner = workspace.role === 'owner';
  const canInvite = workspace.role !== 'member';
  const members = useLoad(useCallback(() => api('GET', `${base}/members`), [base]));
  const action = useAction();

  const setRole = (member, role) => action.run(async () => {
    await api('PATCH', `${base}/members/${member.id}`, { role });
    await members.refresh();
    if (member.user_id === user.id) await reload();
  });
  const remove = (member, self) => window.confirm(self ? 'Leave this workspace?' : `Remove ${member.email}?`)
    && action.run(async () => {
      await api('DELETE', `${base}/members/${member.id}`);
      await (self ? reload() : members.refresh());
    });

  return (
    <section aria-label="People">
      <Notice error={action.error || members.error} />
      <ul className="list">
        {members.data?.members.map((member) => {
          const self = member.user_id === user.id;
          const canRemove = self || isOwner || (canInvite && member.role === 'member');
          return (
            <li key={member.id}>
              <span className="grow">{member.email}{self && ' (you)'}</span>
              {isOwner ? (
                <label>
                  <span className="sr">Role of {member.email}</span>
                  <select value={member.role} disabled={action.busy} onChange={(e) => setRole(member, e.target.value)}>
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                    <option value="owner">Owner</option>
                  </select>
                </label>
              ) : <span className="muted">{member.role}</span>}
              {canRemove && (
                <button className="quiet" disabled={action.busy} onClick={() => remove(member, self)}>
                  {self ? 'Leave' : <>Remove<span className="sr"> {member.email}</span></>}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {canInvite && <Invitations base={base} isOwner={isOwner} />}
    </section>
  );
}

function Invitations({ base, isOwner }) {
  const list = useLoad(useCallback(() => api('GET', `${base}/invitations`), [base]));
  const action = useAction();
  const [link, setLink] = useState(null);

  function invite(event) {
    event.preventDefault();
    const form = event.currentTarget;
    action.run(async () => {
      const made = await api('POST', `${base}/invitations`, {
        email: form.elements.email.value,
        role: form.elements.role?.value || 'member'
      });
      setLink({ email: made.email, url: `${window.location.origin}/#invite=${made.token}` });
      form.reset();
      await list.refresh();
    });
  }
  const revoke = (row) => action.run(async () => {
    await api('DELETE', `${base}/invitations/${row.id}`);
    setLink(null);
    await list.refresh();
  });

  return (
    <>
      <h2>Invitations</h2>
      <form className="card" onSubmit={invite}>
        <label>Email<input name="email" type="email" required maxLength={200} autoComplete="off" /></label>
        {isOwner && (
          <label>Role<select name="role"><option value="member">Member</option><option value="admin">Admin</option></select></label>
        )}
        <button disabled={action.busy}>Create link</button>
      </form>
      <Notice error={action.error || list.error} />
      {link && (
        <div className="card">
          <label>Send this link to {link.email}. It is shown only once.
            <input readOnly value={link.url} onFocus={(e) => e.target.select()} />
          </label>
        </div>
      )}
      <ul className="list">
        {list.data?.invitations.map((row) => (
          <li key={row.id}>
            <span className="grow">{row.email} <span className="muted">
              {row.role}, {row.expired ? 'expired' : `until ${new Date(row.expires_at).toLocaleDateString()}`}
            </span></span>
            <button className="quiet" disabled={action.busy} onClick={() => revoke(row)}>Revoke<span className="sr"> {row.email}</span></button>
          </li>
        ))}
      </ul>
    </>
  );
}
