'use strict';

// Bob owns his own workspace. For every tenant route, he tries to get at Alice's.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const { routes } = require('../functions/api/app');

let app;
const a = {};
const b = {};

// A valid body for each route that takes one, so a refusal can't be a validation error.
const bodies = {
  'PATCH /workspaces/:ws': { name: 'Taken over' },
  'PATCH /workspaces/:ws/members/:id': { role: 'owner' },
  'POST /workspaces/:ws/invitations': { email: 'friend@example.com', role: 'member' },
  'POST /workspaces/:ws/projects': { name: 'Planted' },
  'PATCH /workspaces/:ws/projects/:id': { name: 'Changed' }
};
const tenantRoutes = routes.filter((route) => route.path.includes(':ws'));
const idFor = (path, side) => (path.includes('/members/') ? side.member : path.includes('/invitations/') ? side.invitation : side.project);
const fill = (path, ws, id) => path.replace(':ws', ws).replace(':id', id);
const snapshot = () => JSON.stringify(app.fake.tables);

async function setUp(side, owner, member, invited) {
  side.ws = (await app.call(owner, 'POST', '/workspaces', { name: `${owner} space` })).body.id;
  side.member = (await app.join(owner, side.ws, member, 'member')).id;
  side.invitation = (await app.call(owner, 'POST', `/workspaces/${side.ws}/invitations`, { email: invited })).body.id;
  side.project = (await app.call(owner, 'POST', `/workspaces/${side.ws}/projects`, { name: `${owner} secret plan` })).body.id;
}

before(async () => {
  app = await startApp();
  await setUp(a, 'alice', 'amir', 'later-a@example.com');
  await setUp(b, 'bob', 'anna', 'later-b@example.com');
});
after(() => app.stop());

test('the route list has tenant routes, and every one with a body is covered here', () => {
  assert.equal(tenantRoutes.length, 13);
  for (const { method, path } of tenantRoutes) {
    if (method === 'POST' || method === 'PATCH') assert.ok(bodies[`${method} ${path}`], `add a body for ${method} ${path}`);
  }
});

for (const { method, path } of tenantRoutes) {
  const body = bodies[`${method} ${path}`];

  test(`${method} ${path}: a non-member gets 404 and changes nothing`, async () => {
    const before = snapshot();
    const res = await app.call('bob', method, fill(path, a.ws, idFor(path, a)), body);
    assert.equal(res.status, 404);
    assert.doesNotMatch(res.text, /alice|secret plan/);
    assert.equal(snapshot(), before);

    const missing = await app.call('bob', method, fill(path, '999999', '999999'), body);
    assert.equal(missing.status, 404);
    assert.equal(res.text, missing.text, 'a real workspace must look the same as a missing one');
  });

  if (path.includes(':id')) {
    test(`${method} ${path}: an ID from another workspace gets 404 through your own`, async () => {
      const before = snapshot();
      const res = await app.call('bob', method, fill(path, b.ws, idFor(path, a)), body);
      assert.equal(res.status, 404);
      assert.equal(snapshot(), before);
    });
  }

  test(`${method} ${path}: no sign-in gets 401`, async () => {
    const before = snapshot();
    assert.equal((await app.call(null, method, fill(path, a.ws, idFor(path, a)), body)).status, 401);
    assert.equal(snapshot(), before);
  });
}

test('lists hold only rows of the workspace in the URL', async () => {
  for (const [kind, key] of [['projects', 'project'], ['members', 'member'], ['invitations', 'invitation']]) {
    const res = await app.call('bob', 'GET', `/workspaces/${b.ws}/${kind}`);
    const ids = res.body[kind].map((row) => row.id);
    assert.ok(ids.includes(b[key]));
    assert.ok(!ids.includes(a[key]));
  }
  const me = await app.call('bob', 'GET', '/me');
  assert.deepEqual(me.body.workspaces.map((w) => w.id), [b.ws]);
});

test('a body cannot move a row to another workspace', async () => {
  for (const field of ['workspace_id', 'created_by', 'ROWID']) {
    const made = await app.call('bob', 'POST', `/workspaces/${b.ws}/projects`, { name: 'x', [field]: a.ws });
    assert.equal(made.status, 400);
    const changed = await app.call('bob', 'PATCH', `/workspaces/${b.ws}/projects/${b.project}`, { name: 'x', [field]: a.ws });
    assert.equal(changed.status, 400);
  }
});

test('odd IDs never reach a query', async () => {
  const before = app.fake.log.length;
  for (const id of ["1'%20OR%20'1'='1", '1%20OR%201=1', '-1', '1.5', '1'.repeat(20), 'abc']) {
    assert.equal((await app.call('bob', 'GET', `/workspaces/${id}/projects`)).status, 404);
    assert.equal((await app.call('bob', 'GET', `/workspaces/${b.ws}/projects/${id}`)).status, 404);
  }
  assert.equal(app.fake.log.length, before);
});

test('every tenant query names the workspace, and the workspace check comes first', async () => {
  app.fake.log.length = 0;
  await app.call('bob', 'PATCH', `/workspaces/${b.ws}/projects/${b.project}`, { notes: 'hello' });
  const queries = app.fake.log.filter((c) => c.path === '/query').map((c) => c.body.query);
  assert.match(queries[0], /FROM Members WHERE user_id = '504' AND workspace_id = /);
  assert.ok(queries.length >= 2);
  for (const query of queries) assert.ok(query.includes(`workspace_id = '${b.ws}'`), query);
});

test('a removed member loses access on the next request', async () => {
  const path = `/workspaces/${b.ws}/projects`;
  assert.equal((await app.call('anna', 'GET', path)).status, 200);
  assert.equal((await app.call('bob', 'DELETE', `/workspaces/${b.ws}/members/${b.member}`)).status, 204);
  assert.equal((await app.call('anna', 'GET', path)).status, 404);
});
