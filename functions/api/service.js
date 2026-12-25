'use strict';

// What the app does. Tenant handlers receive `tenant`, which can only see one workspace.

const crypto = require('node:crypto');
const rules = require('./rules');
const { badRequest, forbidden, notFound, conflict } = require('./errors');

const PAGE_SIZE = 50;
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

const workspaceView = (row, role) => ({ id: String(row.ROWID), name: row.workspace_name, role });
const memberView = (row) => ({
  id: String(row.ROWID), user_id: String(row.user_id), email: row.member_email, role: row.member_role
});
const inviteView = (row) => ({
  id: String(row.ROWID),
  email: row.invite_email,
  role: row.invite_role,
  expires_at: new Date(Number(row.expires_ms)).toISOString(),
  expired: Number(row.expires_ms) <= Date.now()
});
const projectView = (row) => ({
  id: String(row.ROWID),
  name: row.project_name,
  notes: row.project_notes || '',
  status: row.project_status,
  created_by: String(row.created_by),
  created_at: new Date(Number(row.created_ms)).toISOString(),
  updated_at: new Date(Number(row.updated_ms)).toISOString()
});

// ---- Signed in, no workspace chosen yet ----

async function me({ user, store }) {
  const memberships = await store.membershipsOf(user.id);
  const rows = memberships.length ? await store.workspacesById(memberships.map((m) => m.workspace_id)) : [];
  const names = new Map(rows.map((row) => [String(row.ROWID), row]));
  return {
    user,
    workspaces: memberships
      .filter((m) => names.has(String(m.workspace_id)))
      .map((m) => workspaceView(names.get(String(m.workspace_id)), m.member_role))
  };
}

async function createWorkspace({ user, store, body }) {
  rules.onlyFields(body, ['name']);
  const row = await store.addWorkspace(rules.text(body.name, 'name', 100), user.id);
  const id = String(row.ROWID);
  try {
    await store.tenant(id).addMember(user, 'owner');
  } catch (err) {
    // There are no transactions, so undo by hand. If this fails too, a workspace row
    // without members stays behind. Nobody can open it.
    await store.removeNewWorkspace(id).catch(() => {});
    throw err;
  }
  return { status: 201, body: workspaceView(row, 'owner') };
}

async function acceptInvitation({ user, store, body }) {
  rules.onlyFields(body, ['token']);
  if (typeof body.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) throw notFound();
  const invite = await store.invitationByTokenHash(hash(body.token));
  if (!invite || Number(invite.expires_ms) <= Date.now()) throw notFound();
  if (invite.invite_email !== user.email) {
    throw forbidden('This invitation was sent to a different email address');
  }
  const tenant = store.tenant(String(invite.workspace_id));
  const workspace = await tenant.workspace();
  if (!workspace) throw notFound();
  // If two requests race, the unique member_key lets one insert win and the other
  // finds that row. An existing member keeps their role.
  const { row } = await tenant.addMember(user, invite.invite_role);
  await tenant.removeInvitation(String(invite.ROWID));
  return workspaceView(workspace, row.member_role);
}

// ---- Inside one workspace ----

async function getWorkspace({ tenant, role }) {
  const row = await tenant.workspace();
  if (!row) throw notFound();
  return workspaceView(row, role);
}

async function renameWorkspace({ tenant, role, body }) {
  rules.onlyFields(body, ['name']);
  return workspaceView(await tenant.renameWorkspace(rules.text(body.name, 'name', 100)), role);
}

const listMembers = async ({ tenant }) => ({ members: (await tenant.members()).map(memberView) });

async function changeRole({ tenant, params, body }) {
  rules.onlyFields(body, ['role']);
  const role = rules.oneOf(body.role, 'role', rules.ROLES);
  const member = await tenant.member(params.id);
  if (!member) throw notFound();
  if (member.member_role !== role) await switchRole(tenant, member, role);
  return memberView({ ...member, member_role: role });
}

// A workspace must keep an owner, also when two owners step down at the same moment. A
// conditional UPDATE is not a lock, so it can't decide this.
// So: write first, then look, and undo it if no owner is left. Each request looks after its
// own write, so the last one to write always sees what the others did.
async function switchRole(tenant, member, role) {
  const from = member.member_role;
  const id = String(member.ROWID);
  const lastOwner = () => conflict('A workspace needs at least one owner');
  if (from === 'owner' && !(await tenant.owners()).some((row) => String(row.ROWID) !== id)) throw lastOwner();

  // No row changed: either someone else was faster, or the SDK sent our update twice and
  // this is the answer to the second one. If the role is what we wanted, go on.
  if (!await tenant.changeRole(id, from, role) && (await tenant.member(id))?.member_role !== role) {
    throw conflict('This role just changed. Reload and try again');
  }
  if (from !== 'owner') return;

  let owners = [];
  try {
    owners = await tenant.owners();
  } finally {
    // Also when the check itself failed: then we don't know, so undo it.
    if (!owners.length) await makeOwnerAgain(tenant, id, role);
  }
  if (!owners.length) throw lastOwner();
}

async function makeOwnerAgain(tenant, id, role) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await tenant.changeRole(id, role, 'owner');
    } catch (err) {
      if (attempt === 3) throw err;
    }
  }
}

async function removeMember({ user, tenant, role, params }) {
  const member = await tenant.member(params.id);
  if (!member) throw notFound();
  const self = String(member.user_id) === user.id;
  // Anyone can leave. Admins can remove members. Only owners can remove admins and owners.
  if (!self) rules.requireRole(role, member.member_role === 'member' ? 'admin' : 'owner');
  if (member.member_role === 'owner') await switchRole(tenant, member, 'member');
  const now = member.member_role === 'owner' ? 'member' : member.member_role;
  if (!await tenant.removeMember(params.id, now)) throw conflict('This role just changed. Reload and try again');
  // An invitation that was accepted but not cleaned up would let them straight back in.
  const invite = await tenant.invitationByEmail(member.member_email);
  if (invite) await tenant.removeInvitation(String(invite.ROWID));
  return { status: 204 };
}

const listInvitations = async ({ tenant }) => ({ invitations: (await tenant.invitations()).map(inviteView) });

async function invite({ user, tenant, role, body }) {
  rules.onlyFields(body, ['email', 'role']);
  const email = rules.email(body.email);
  const invitedRole = rules.oneOf(body.role ?? 'member', 'role', ['member', 'admin']);
  if (invitedRole === 'admin') rules.requireRole(role, 'owner');
  if (await tenant.memberByEmail(email)) throw conflict('This person is already a member');

  // Inviting the same address again replaces the old link.
  const old = await tenant.invitationByEmail(email);
  if (old) {
    if (old.invite_role === 'admin') rules.requireRole(role, 'owner');
    await tenant.removeInvitation(String(old.ROWID));
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hash(token);
  const { row } = await tenant.addInvitation({
    email,
    role: invitedRole,
    invitedBy: user.id,
    tokenHash,
    expiresMs: Date.now() + rules.INVITE_DAYS * 24 * 60 * 60 * 1000
  });
  if (row.token_hash !== tokenHash) throw conflict('Someone else just invited this person. Reload and try again');
  // The token is shown once. Only its hash is stored.
  return { status: 201, body: { ...inviteView(row), token } };
}

async function revokeInvitation({ tenant, params }) {
  if (!await tenant.removeInvitation(params.id)) throw notFound();
  return { status: 204 };
}

async function listProjects({ tenant, query }) {
  const raw = query.get('page') ?? '1';
  if (!/^[1-9]\d{0,4}$/.test(raw)) throw badRequest('"page" must be a whole number from 1');
  const page = Number(raw);
  const rows = await tenant.projects((page - 1) * PAGE_SIZE, PAGE_SIZE + 1);
  return { projects: rows.slice(0, PAGE_SIZE).map(projectView), page, has_more: rows.length > PAGE_SIZE };
}

function projectFields(body) {
  rules.onlyFields(body, ['name', 'notes', 'status']);
  const values = {};
  if (body.name !== undefined) values.project_name = rules.text(body.name, 'name', 120);
  if (body.notes !== undefined) values.project_notes = rules.optionalText(body.notes, 'notes', 5000);
  if (body.status !== undefined) values.project_status = rules.oneOf(body.status, 'status', rules.PROJECT_STATUSES);
  return values;
}

async function createProject({ user, tenant, body }) {
  const values = projectFields(body);
  if (!values.project_name) throw badRequest('"name" is required');
  const now = Date.now();
  const row = await tenant.addProject({
    project_notes: '', project_status: 'active', ...values, created_by: user.id, created_ms: now, updated_ms: now
  });
  return { status: 201, body: projectView(row) };
}

async function getProject({ tenant, params }) {
  const row = await tenant.project(params.id);
  if (!row) throw notFound();
  return projectView(row);
}

async function updateProject({ tenant, params, body }) {
  const values = projectFields(body);
  if (!Object.keys(values).length) throw badRequest('Nothing to change');
  if (!await tenant.updateProject(params.id, { ...values, updated_ms: Date.now() })) throw notFound();
  return getProject({ tenant, params });
}

async function deleteProject({ tenant, params }) {
  if (!await tenant.removeProject(params.id)) throw notFound();
  return { status: 204 };
}

module.exports = {
  me, createWorkspace, acceptInvitation,
  getWorkspace, renameWorkspace,
  listMembers, changeRole, removeMember,
  listInvitations, invite, revokeInvitation,
  listProjects, createProject, getProject, updateProject, deleteProject
};
