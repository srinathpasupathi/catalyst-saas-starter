'use strict';

// HTTP: routing, the tenant check, body parsing and error replies.

const service = require('./service');
const { HttpError, badRequest, notFound } = require('./errors');
const { requireRole } = require('./rules');

const MAX_BODY_BYTES = 32 * 1024;

// A path that contains :ws is a tenant route. The handler runs only after dispatch()
// has found the caller's membership in that workspace. `role` is the lowest role allowed.
const routes = [
  ['GET', '/me', service.me],
  ['POST', '/workspaces', service.createWorkspace],
  ['POST', '/invitations/accept', service.acceptInvitation],

  ['GET', '/workspaces/:ws', service.getWorkspace, 'member'],
  ['PATCH', '/workspaces/:ws', service.renameWorkspace, 'admin'],
  ['GET', '/workspaces/:ws/members', service.listMembers, 'member'],
  ['PATCH', '/workspaces/:ws/members/:id', service.changeRole, 'owner'],
  ['DELETE', '/workspaces/:ws/members/:id', service.removeMember, 'member'],
  ['GET', '/workspaces/:ws/invitations', service.listInvitations, 'admin'],
  ['POST', '/workspaces/:ws/invitations', service.invite, 'admin'],
  ['DELETE', '/workspaces/:ws/invitations/:id', service.revokeInvitation, 'admin'],
  ['GET', '/workspaces/:ws/projects', service.listProjects, 'member'],
  ['POST', '/workspaces/:ws/projects', service.createProject, 'member'],
  ['GET', '/workspaces/:ws/projects/:id', service.getProject, 'member'],
  ['PATCH', '/workspaces/:ws/projects/:id', service.updateProject, 'member'],
  ['DELETE', '/workspaces/:ws/projects/:id', service.deleteProject, 'admin']
].map(([method, path, handler, role]) => ({
  method,
  path,
  handler,
  role,
  // IDs are digits only, so nothing else ever reaches a query.
  pattern: new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>\\d{1,19})')}$`)
}));

// A tenant route without a role would skip the check, so refuse to start.
for (const route of routes) {
  if (route.path.includes(':ws') !== Boolean(route.role)) throw new Error(`Route ${route.path} has no role`);
}

function createHandler({ connect }) {
  return async function handler(req, res) {
    try {
      const result = await dispatch(req, connect);
      if (result && typeof result.status === 'number') return reply(res, result.status, result.body);
      return reply(res, 200, result);
    } catch (err) {
      if (err instanceof HttpError) return reply(res, err.status, { error: err.code, message: err.message });
      // SDK rejections are plain objects with statusCode, code and message, not always Errors.
      // Log those fields only: some SDK errors carry the request headers.
      console.error('api failed:', err && err.statusCode, err && err.code, err && err.message);
      return reply(res, 500, { error: 'server_error', message: 'Something went wrong. Try again' });
    }
  };
}

async function dispatch(req, connect) {
  const url = new URL(`http://localhost${req.url}`);
  const path = url.pathname.replace(/^\/server\/api(?=\/|$)/, '').replace(/\/+$/, '') || '/';

  const onPath = routes.filter((route) => route.pattern.test(path));
  if (!onPath.length) throw notFound();
  const route = onPath.find((candidate) => candidate.method === req.method);
  if (!route) throw new HttpError(405, 'method_not_allowed', 'This address does not support that method');

  const { user, store } = await connect(req);
  const { ws, ...params } = route.pattern.exec(path).groups || {};
  const context = { user, params, query: url.searchParams };

  if (route.role) {
    // The membership is read on every request, so a removed member loses access at once.
    const tenant = store.tenant(ws);
    const membership = await tenant.membership(user.id);
    if (!membership) throw notFound();
    requireRole(membership.member_role, route.role);
    Object.assign(context, { tenant, role: membership.member_role });
  } else {
    context.store = store;
  }

  if (req.method === 'POST' || req.method === 'PATCH') context.body = await readJson(req);
  return route.handler(context);
}

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, 'unsupported_media_type', 'Send Content-Type: application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, 'too_large', 'The body is too large');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw badRequest('The body is not valid JSON');
  }
}

function reply(res, status, body) {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (body === undefined) {
    res.writeHead(status, headers);
    return res.end();
  }
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
  return res.end(JSON.stringify(body));
}

module.exports = { createHandler, routes };
