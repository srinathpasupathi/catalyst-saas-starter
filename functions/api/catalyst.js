'use strict';

// The only file that talks to Catalyst.

const { zcAuth, UserManagement } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { unauthorized } = require('./errors');

const PAGE = 300; // a ZCQL SELECT stops at 300 rows without an error, so always page. LIMIT counts from 1

// Returns the signed-in user and a store. Throws 401 if nobody is signed in.
async function connect(req) {
  const user = await currentUser(req);
  // Admin scope, because Data Store permissions apply to a whole table and a role.
  // They can't say "only rows of your workspace". So the App User role gets no access
  // to these tables at all, and tenant() below decides which rows a request can see.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  return { user, store: createStore(new Datastore(app)) };
}

async function currentUser(req) {
  let user;
  try {
    // User scope makes the SDK refuse a request that carries no user credentials.
    const app = await zcAuth.init(req, { scope: 'user' });
    user = await new UserManagement(app).getCurrentUser();
  } catch (err) {
    // The SDK throws one of these two when the request has no user credentials. If the
    // API turns the credentials down, the SDK rejects with that response's status code.
    const missing = ['app/AUTH_ERROR', 'app/INVALID_CREDENTIAL'].includes(err.code);
    if (missing || err.statusCode === 401 || err.statusCode === 403) throw unauthorized();
    throw err;
  }
  if (!user || !user.user_id || !user.email_id || user.status !== 'ACTIVE') throw unauthorized();
  return {
    id: String(user.user_id),
    email: String(user.email_id).toLowerCase(),
    name: [user.first_name, user.last_name].filter(Boolean).join(' ')
  };
}

// ZCQL has no bound parameters, so nothing reaches a query string unless it is made
// of these characters. Names and notes never go into ZCQL. They only travel as JSON.
function quote(value) {
  const string = String(value);
  if (!/^[A-Za-z0-9._%+@:-]{1,255}$/.test(string)) throw new Error('Refused to put this value in a query');
  return `'${string}'`;
}

function createStore(datastore) {
  const table = (name) => datastore.table(name);

  async function select(name, where, { order, offset = 0, limit = PAGE } = {}) {
    const conditions = Object.entries(where).map(([column, value]) => (Array.isArray(value)
      ? `${column} IN (${value.map(quote).join(',')})`
      : `${column} = ${quote(value)}`));
    if (!conditions.length) throw new Error('Refused to query without a condition');
    const rows = await datastore.executeZCQLQuery(
      `SELECT * FROM ${name} WHERE ${conditions.join(' AND ')}` +
      `${order ? ` ORDER BY ${order}` : ''} LIMIT ${Number(offset) + 1},${Number(limit)}`
    );
    return (rows || []).map((row) => row[name]);
  }

  async function selectAll(name, where, order) {
    const all = [];
    for (;;) {
      const rows = await select(name, where, { order, offset: all.length });
      all.push(...rows);
      if (rows.length < PAGE) return all;
    }
  }

  const first = async (name, where) => (await select(name, where, { limit: 1 }))[0] || null;

  // A conditional UPDATE. Returns true if a row matched. It's a filter, not a lock, so never
  // use the answer to decide which of two requests wins.
  async function updateWhere(name, assignment, condition) {
    const rows = await datastore.executeZCQLQuery(`UPDATE ${name} SET ${assignment} WHERE ${condition}`);
    return Boolean(rows && rows.length);
  }

  // Insert a row whose key column is unique. If the insert fails, look the key up:
  // finding a row means that someone (or an earlier try of ours) got there first.
  async function insertUnique(name, keyColumn, row) {
    try {
      return { created: true, row: await table(name).insertRow(row) };
    } catch (err) {
      const existing = await first(name, { [keyColumn]: row[keyColumn] });
      if (!existing) throw err;
      return { created: false, row: existing };
    }
  }

  // Everything that belongs to one workspace. There is no way to reach a row through
  // this object without the workspace_id condition.
  function tenant(workspaceId) {
    const scoped = (where = {}) => ({ ...where, workspace_id: workspaceId });

    // updateRow and deleteRow take only a ROWID, so read the row inside the workspace
    // first. Rows never change workspace, so the answer can't go stale in between.
    async function change(name, id, values) {
      if (!await first(name, scoped({ ROWID: id }))) return null;
      return table(name).updateRow({ ...values, ROWID: id });
    }
    async function remove(name, id) {
      if (!await first(name, scoped({ ROWID: id }))) return false;
      try {
        await table(name).deleteRow(id);
      } catch (err) {
        // The SDK resends a request when the connection drops, so the row may be gone already.
        if (await first(name, scoped({ ROWID: id }))) throw err;
      }
      return true;
    }

    return {
      workspace: () => first('Workspaces', { ROWID: workspaceId }),
      renameWorkspace: (name) => table('Workspaces').updateRow({ ROWID: workspaceId, workspace_name: name }),

      membership: (userId) => first('Members', scoped({ user_id: userId })),
      members: () => selectAll('Members', scoped(), 'created_ms ASC'),
      member: (id) => first('Members', scoped({ ROWID: id })),
      memberByEmail: (email) => first('Members', scoped({ member_email: email })),
      owners: () => select('Members', scoped({ member_role: 'owner' }), { limit: 2 }),
      addMember: (user, role) => insertUnique('Members', 'member_key', {
        member_key: `${workspaceId}:${user.id}`,
        workspace_id: workspaceId,
        user_id: user.id,
        member_email: user.email,
        member_role: role,
        created_ms: Date.now()
      }),
      // Changes the role if it is still `from`. Not a lock: see switchRole() in service.js.
      changeRole: (id, from, to) => updateWhere('Members', `member_role = ${quote(to)}`,
        `ROWID = ${quote(id)} AND workspace_id = ${quote(workspaceId)} AND member_role = ${quote(from)}`),
      // Only while the role is still the one that the caller was allowed to remove. Returns
      // false if the member is still there.
      removeMember: async (id, role) => {
        await datastore.executeZCQLQuery(`DELETE FROM Members WHERE ROWID = ${quote(id)} ` +
          `AND workspace_id = ${quote(workspaceId)} AND member_role = ${quote(role)}`);
        return !await first('Members', scoped({ ROWID: id }));
      },

      invitations: () => selectAll('Invitations', scoped(), 'expires_ms ASC'),
      invitationByEmail: (email) => first('Invitations', scoped({ invite_email: email })),
      addInvitation: (invite) => insertUnique('Invitations', 'invite_key', {
        invite_key: `${workspaceId}:${invite.email}`,
        token_hash: invite.tokenHash,
        workspace_id: workspaceId,
        invite_email: invite.email,
        invite_role: invite.role,
        invited_by: invite.invitedBy,
        expires_ms: invite.expiresMs
      }),
      removeInvitation: (id) => remove('Invitations', id),

      projects: (offset, limit) => select('Projects', scoped(), { order: 'created_ms DESC', offset, limit }),
      project: (id) => first('Projects', scoped({ ROWID: id })),
      addProject: (values) => table('Projects').insertRow({ ...values, workspace_id: workspaceId }),
      updateProject: (id, values) => change('Projects', id, values),
      removeProject: (id) => remove('Projects', id)
    };
  }

  return {
    tenant,
    // The lookups below run before we know the workspace. They are keyed by the
    // signed-in user or by the hash of a secret token, never by an ID from the URL.
    membershipsOf: (userId) => selectAll('Members', { user_id: userId }, 'created_ms ASC'),
    workspacesById: async (ids) => {
      const rows = [];
      for (let i = 0; i < ids.length; i += 100) {
        rows.push(...await select('Workspaces', { ROWID: ids.slice(i, i + 100) }));
      }
      return rows;
    },
    invitationByTokenHash: (hash) => first('Invitations', { token_hash: hash }),
    addWorkspace: (name, userId) => table('Workspaces').insertRow({
      workspace_name: name, created_by: userId, created_ms: Date.now()
    }),
    removeNewWorkspace: (id) => table('Workspaces').deleteRow(id)
  };
}

module.exports = { connect, quote };
