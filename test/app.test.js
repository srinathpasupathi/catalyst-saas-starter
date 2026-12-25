'use strict';

const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp } = require('./helpers');
const { quote } = require('../functions/api/catalyst');
const { email } = require('../functions/api/rules');

let app;
let ws;
beforeEach(async () => {
  mock.method(console, 'error', () => {});
  app = await startApp();
  ws = (await app.call('alice', 'POST', '/workspaces', { name: 'Acme' })).body.id;
});
afterEach(async () => {
  mock.restoreAll();
  await app.stop();
});

const isInsert = (table) => (c) => c.method === 'POST' && c.path === `/table/${table}/row`;

test('sign-in: missing, unknown and disabled users get 401', async () => {
  for (const user of [null, 'stranger', 'gone']) assert.equal((await app.call(user, 'GET', '/me')).status, 401);
  assert.equal((await app.call('alice', 'GET', '/me')).body.user.email, 'alice@example.com');
});

test('an outage while checking the user is a 500, not a 401', async () => {
  app.fake.failNext((c) => c.path === '/project-user/current');
  const res = await app.call('alice', 'GET', '/me');
  assert.equal(res.status, 500);
  assert.doesNotMatch(res.text, /fault/i);
});

test('routing: unknown address 404, wrong method 405, URL prefix is optional', async () => {
  assert.equal((await app.call('alice', 'GET', '/nope')).status, 404);
  assert.equal((await app.call('alice', 'DELETE', '/me')).status, 405);
  assert.equal((await app.call('alice', 'GET', '/server/api/me')).status, 200);
});

test('body: wrong type, bad JSON, too large, wrong shape', async () => {
  const send = (body, headers) => app.call('alice', 'POST', '/workspaces', body, headers);
  assert.equal((await send('{"name":"x"}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await send('{')).status, 400);
  assert.equal((await send({ name: 'x'.repeat(40000) })).status, 413);
  for (const body of [[], 'null', { name: '  ' }, { name: 5 }, { name: 'x'.repeat(101) }, {}]) {
    assert.equal((await send(body)).status, 400);
  }
});

test('workspace creation is undone when the owner row cannot be written', async () => {
  app.fake.failNext(isInsert('Members'));
  assert.equal((await app.call('bob', 'POST', '/workspaces', { name: 'Half' })).status, 500);
  assert.equal(app.fake.tables.Workspaces.length, 1);
});

test('workspace creation survives a lost response for the owner row', async () => {
  app.fake.failNext(isInsert('Members'), { after: true });
  assert.equal((await app.call('bob', 'POST', '/workspaces', { name: 'Fine' })).status, 201);
  assert.equal((await app.call('bob', 'GET', '/me')).body.workspaces[0].role, 'owner');
});

test('projects: create, read, change, list, delete', async () => {
  const base = `/workspaces/${ws}/projects`;
  const made = await app.call('alice', 'POST', base, { name: "O'Brien's <b>plan</b>", notes: "'; DROP" });
  assert.equal(made.status, 201);
  assert.equal(made.body.name, "O'Brien's <b>plan</b>");
  const one = `${base}/${made.body.id}`;
  assert.equal((await app.call('alice', 'PATCH', one, { status: 'done', notes: '' })).body.status, 'done');
  assert.equal((await app.call('alice', 'PATCH', one, {})).status, 400);
  assert.equal((await app.call('alice', 'PATCH', one, { status: 'nope' })).status, 400);
  assert.equal((await app.call('alice', 'GET', one)).body.notes, '');
  assert.equal((await app.call('alice', 'DELETE', one)).status, 204);
  assert.equal((await app.call('alice', 'GET', one)).status, 404);
  assert.equal((await app.call('alice', 'DELETE', one)).status, 404);
});

test('project list pages do not overlap', async () => {
  for (let i = 0; i < 55; i++) {
    app.fake.insert('Projects', {
      workspace_id: ws, project_name: `p${i}`, project_status: 'active', created_by: '501', created_ms: i, updated_ms: i
    });
  }
  const one = (await app.call('alice', 'GET', `/workspaces/${ws}/projects`)).body;
  const two = (await app.call('alice', 'GET', `/workspaces/${ws}/projects?page=2`)).body;
  assert.deepEqual([one.projects.length, one.has_more, two.projects.length, two.has_more], [50, true, 5, false]);
  assert.equal(new Set([...one.projects, ...two.projects].map((p) => p.id)).size, 55);
  for (const page of ['0', '-1', 'x', '1.5']) {
    assert.equal((await app.call('alice', 'GET', `/workspaces/${ws}/projects?page=${page}`)).status, 400);
  }
});

test('more than 300 members are all listed', async () => {
  for (let i = 0; i < 305; i++) {
    app.fake.insert('Members', {
      member_key: `${ws}:9${i}`, workspace_id: ws, user_id: `9${i}`, member_email: `u${i}@example.com`,
      member_role: 'member', created_ms: i
    });
  }
  assert.equal((await app.call('alice', 'GET', `/workspaces/${ws}/members`)).body.members.length, 306);
  const ids = (await app.call('alice', 'GET', `/workspaces/${ws}/members`)).body.members.map((m) => m.id);
  assert.equal(new Set(ids).size, 306);
});

test('roles: what a member and an admin may not do', async () => {
  const member = await app.join('alice', ws, 'amir', 'member');
  const admin = await app.join('alice', ws, 'anna', 'admin');
  const owner = (await app.call('alice', 'GET', `/workspaces/${ws}/members`)).body.members.find((m) => m.role === 'owner');
  const project = (await app.call('amir', 'POST', `/workspaces/${ws}/projects`, { name: 'Shared' })).body;

  const refused = [
    ['amir', 'PATCH', `/workspaces/${ws}`, { name: 'x' }],
    ['amir', 'GET', `/workspaces/${ws}/invitations`],
    ['amir', 'POST', `/workspaces/${ws}/invitations`, { email: 'x@example.com' }],
    ['amir', 'DELETE', `/workspaces/${ws}/projects/${project.id}`],
    ['amir', 'PATCH', `/workspaces/${ws}/members/${member.id}`, { role: 'owner' }],
    ['amir', 'DELETE', `/workspaces/${ws}/members/${admin.id}`],
    ['anna', 'PATCH', `/workspaces/${ws}/members/${admin.id}`, { role: 'owner' }],
    ['anna', 'DELETE', `/workspaces/${ws}/members/${owner.id}`],
    ['anna', 'POST', `/workspaces/${ws}/invitations`, { email: 'x@example.com', role: 'admin' }]
  ];
  for (const [user, method, url, body] of refused) {
    assert.equal((await app.call(user, method, url, body)).status, 403, `${user} ${method} ${url}`);
  }
  assert.equal((await app.call('anna', 'DELETE', `/workspaces/${ws}/members/${member.id}`)).status, 204);
  assert.equal((await app.call('anna', 'DELETE', `/workspaces/${ws}/members/${admin.id}`)).status, 204, 'anyone can leave');
});

test('the last owner cannot leave or step down', async () => {
  const [owner] = (await app.call('alice', 'GET', `/workspaces/${ws}/members`)).body.members;
  const url = `/workspaces/${ws}/members/${owner.id}`;
  assert.equal((await app.call('alice', 'DELETE', url)).status, 409);
  assert.equal((await app.call('alice', 'PATCH', url, { role: 'member' })).status, 409);
  const amir = await app.join('alice', ws, 'amir', 'member');
  await app.call('alice', 'PATCH', `/workspaces/${ws}/members/${amir.id}`, { role: 'owner' });
  assert.equal((await app.call('alice', 'DELETE', url)).status, 204);
});

const ownersOf = () => app.fake.tables.Members.filter((m) => m.member_role === 'owner').length;
const isUpdate = (c) => c.path === '/query' && c.body.query.startsWith('UPDATE Members ');
const isOwnerCheck = (c) => c.path === '/query' && c.body.query.includes("member_role = 'owner'") && c.body.query.startsWith('SELECT');

test('owners who demote each other or leave at the same moment never leave zero owners', async () => {
  await app.join('alice', ws, 'amir', 'member');
  const start = app.fake.tables.Members.map((row) => ({ ...row, member_role: 'owner' }));
  const [alice, amir] = start.map((row) => `/workspaces/${ws}/members/${row.ROWID}`);
  for (const attempt of [
    () => [app.call('alice', 'PATCH', amir, { role: 'member' }), app.call('amir', 'PATCH', alice, { role: 'member' })],
    () => [app.call('alice', 'PATCH', alice, { role: 'member' }), app.call('amir', 'PATCH', amir, { role: 'member' })],
    () => [app.call('alice', 'DELETE', alice), app.call('amir', 'DELETE', amir)]
  ]) {
    for (let round = 0; round < 10; round++) {
      app.fake.tables.Members.splice(0, Infinity, ...start.map((row) => ({ ...row })));
      const results = await Promise.all(attempt());
      assert.ok(ownersOf() >= 1, results.map((r) => r.status).join());
      assert.ok(results.some((r) => r.status !== 200 && r.status !== 204), 'at least one is refused');
    }
  }
});

test('the owner who writes last sees that nobody is left, and is put back', async () => {
  const amir = await app.join('alice', ws, 'amir', 'member');
  await app.call('alice', 'PATCH', `/workspaces/${ws}/members/${amir.id}`, { role: 'owner' });
  const rows = app.fake.tables.Members;
  let checks = 0;
  // Alice steps down just after Amir's first look and before his second one.
  app.fake.failNext((call) => {
    if (isOwnerCheck(call) && ++checks === 2) rows.find((m) => m.user_id === '501').member_role = 'member';
    return false;
  });
  const res = await app.call('amir', 'PATCH', `/workspaces/${ws}/members/${amir.id}`, { role: 'member' });
  assert.equal(res.status, 409);
  assert.equal(checks, 2);
  assert.equal(rows.find((m) => m.user_id === '502').member_role, 'owner');
});

test('a step down that cannot be checked is undone', async () => {
  const amir = await app.join('alice', ws, 'amir', 'member');
  const url = `/workspaces/${ws}/members/${amir.id}`;
  await app.call('alice', 'PATCH', url, { role: 'owner' });
  let checks = 0;
  app.fake.failNext((c) => isOwnerCheck(c) && ++checks === 2);
  // The first try to undo it fails as well.
  let updates = 0;
  app.fake.failNext((c) => isUpdate(c) && ++updates === 2);
  assert.equal((await app.call('alice', 'PATCH', url, { role: 'member' })).status, 500);
  assert.equal(ownersOf(), 2);
});

test('role changes survive an update that the SDK sends twice', async () => {
  const amir = await app.join('alice', ws, 'amir', 'member');
  const url = `/workspaces/${ws}/members/${amir.id}`;
  for (const [role, owners] of [['owner', 2], ['member', 1]]) {
    app.fake.failNext(isUpdate, { drop: true });
    assert.equal((await app.call('alice', 'PATCH', url, { role })).status, 200);
    assert.equal(ownersOf(), owners);
  }
});

test('an admin cannot remove someone who becomes an owner at that moment', async () => {
  const amir = await app.join('alice', ws, 'amir', 'member');
  await app.join('alice', ws, 'anna', 'admin');
  app.fake.failNext((call) => {
    if (call.path === '/query' && call.body.query.startsWith('DELETE FROM Members')) {
      app.fake.tables.Members.find((m) => m.user_id === '502').member_role = 'owner';
    }
    return false;
  });
  assert.equal((await app.call('anna', 'DELETE', `/workspaces/${ws}/members/${amir.id}`)).status, 409);
  assert.equal(app.fake.tables.Members.length, 3);
});

test('a write that the SDK sends twice still gives one member and a working invitation', async () => {
  app.fake.failNext(isInsert('Invitations'), { drop: true });
  const invite = await app.call('alice', 'POST', `/workspaces/${ws}/invitations`, { email: 'amir@example.com' });
  assert.equal(invite.status, 201);
  app.fake.failNext(isInsert('Members'), { drop: true });
  app.fake.failNext((c) => c.method === 'DELETE', { drop: true });
  assert.equal((await app.call('amir', 'POST', '/invitations/accept', { token: invite.body.token })).status, 200);
  assert.equal(app.fake.log.filter(isInsert('Invitations')).length, 2, 'the SDK did send it twice');
  assert.equal(app.fake.tables.Members.length, 2);
  assert.equal(app.fake.tables.Invitations.length, 0);
});

test('every SDK component is given the app', () => {
  const dir = path.join(__dirname, '../functions/api');
  let found = 0;
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    if (file !== 'catalyst.js') assert.doesNotMatch(code, /@zcatalyst\//, `${file} must not use the SDK`);
    for (const [call] of code.matchAll(/new (?:Datastore|UserManagement)\b\s*(?:\([^)]*\))?/g)) {
      found++;
      assert.match(call, /\(app\)$/, `${file}: ${call}`);
    }
  }
  assert.equal(found, 2);
});

test('requests that overlap keep their own user, and only data calls use the admin token', async () => {
  app.fake.log.length = 0;
  const users = ['alice', 'amir', 'anna', 'bob'];
  const results = await Promise.all(Array.from({ length: 40 }, (_, i) => app.call(users[i % 4], 'GET', '/me')));
  results.forEach((res, i) => assert.equal(res.body.user.email, `${users[i % 4]}@example.com`));
  for (const call of app.fake.log) {
    assert.equal(call.token === 'local-admin-token', call.path !== '/project-user/current', call.path);
  }
});

test('invitations: only the hash is stored, and only the invited address can use the link', async () => {
  const { body } = await app.call('alice', 'POST', `/workspaces/${ws}/invitations`, { email: 'Amir@Example.com' });
  assert.equal(body.token.length, 43);
  assert.ok(!JSON.stringify(app.fake.tables).includes(body.token));
  const list = await app.call('alice', 'GET', `/workspaces/${ws}/invitations`);
  assert.equal(list.body.invitations[0].token, undefined);

  assert.equal((await app.call('bob', 'POST', '/invitations/accept', { token: body.token })).status, 403);
  assert.equal((await app.call('amir', 'POST', '/invitations/accept', { token: body.token })).status, 200);
  assert.equal((await app.call('amir', 'POST', '/invitations/accept', { token: body.token })).status, 404, 'used once');
  assert.equal((await app.call('alice', 'POST', `/workspaces/${ws}/invitations`, { email: 'amir@example.com' })).status, 409);
});

test('invitations: expired, revoked, replaced and made-up tokens all look the same', async () => {
  const invite = async () => (await app.call('alice', 'POST', `/workspaces/${ws}/invitations`, { email: 'amir@example.com' })).body;
  const accept = (token) => app.call('amir', 'POST', '/invitations/accept', { token });

  const replaced = await invite();
  const revoked = await invite();
  assert.equal(app.fake.tables.Invitations.length, 1);
  assert.equal((await accept(replaced.token)).status, 404);
  await app.call('alice', 'DELETE', `/workspaces/${ws}/invitations/${revoked.id}`);
  assert.equal((await accept(revoked.token)).status, 404);
  const expired = await invite();
  app.fake.tables.Invitations[0].expires_ms = String(Date.now() - 1);
  assert.equal((await accept(expired.token)).status, 404);
  for (const token of ['x'.repeat(43), "' OR ''='", 5, undefined]) assert.equal((await accept(token)).status, 404);
  assert.equal(app.fake.tables.Members.length, 1);
});

test('accepting twice at the same time makes one member', async () => {
  const { token } = (await app.call('alice', 'POST', `/workspaces/${ws}/invitations`, { email: 'amir@example.com' })).body;
  const results = await Promise.all([1, 2, 3].map(() => app.call('amir', 'POST', '/invitations/accept', { token })));
  assert.ok(results.some((r) => r.status === 200));
  assert.ok(results.every((r) => r.status === 200 || r.status === 404));
  assert.equal(app.fake.tables.Members.filter((m) => m.user_id === '502').length, 1);
});

test('a removed member cannot come back through an invitation that was left behind', async () => {
  const { token } = (await app.call('alice', 'POST', `/workspaces/${ws}/invitations`, { email: 'amir@example.com' })).body;
  app.fake.failNext((c) => c.method === 'DELETE' && c.path.startsWith('/table/Invitations'));
  assert.equal((await app.call('amir', 'POST', '/invitations/accept', { token })).status, 500);
  const amir = (await app.call('alice', 'GET', `/workspaces/${ws}/members`)).body.members.find((m) => m.user_id === '502');
  await app.call('alice', 'DELETE', `/workspaces/${ws}/members/${amir.id}`);
  assert.equal((await app.call('amir', 'POST', '/invitations/accept', { token })).status, 404);
});

test('an accepted invitation never changes the role of an existing member', async () => {
  const { token } = (await app.call('alice', 'POST', `/workspaces/${ws}/invitations`, { email: 'amir@example.com', role: 'admin' })).body;
  app.fake.insert('Members', {
    member_key: `${ws}:502`, workspace_id: ws, user_id: '502', member_email: 'amir@example.com', member_role: 'member', created_ms: 1
  });
  assert.equal((await app.call('amir', 'POST', '/invitations/accept', { token })).body.role, 'member');
});

test('ZCQL values and email addresses are checked against an allow list', () => {
  assert.equal(quote('a.b+c@example.com'), "'a.b+c@example.com'");
  for (const value of ["a'b", 'a b', 'a\\', 'a"b', 'a;b', '', 'a\nb', 'x'.repeat(256)]) assert.throws(() => quote(value));
  assert.equal(email(' A@Example.com '), 'a@example.com');
  for (const value of ["o'brien@example.com", 'a@b', 'a b@example.com', '', null, `${'x'.repeat(200)}@example.com`]) {
    assert.throws(() => email(value));
  }
});

test('error replies and logs do not leak credentials', async () => {
  app.fake.failNext((c) => c.path === '/query');
  const res = await app.call('alice', 'GET', '/me');
  assert.equal(res.status, 500);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(console.error.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(console.error.mock.calls[0].arguments), /token|alice/);
});

test('the README lists every table and column that the code uses', () => {
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  for (const [table, columns] of Object.entries(require('../schema.json'))) {
    const section = readme.split(`**${table}**`)[1]?.split('**')[0] || '';
    for (const [name, { type, unique, mandatory }] of Object.entries(columns)) {
      const row = `| \`${name}\` | ${type} | ${mandatory ? 'yes' : 'no'} | ${unique ? 'yes' : 'no'} |`;
      assert.ok(section.includes(row), `${table}: ${row}`);
    }
  }
});
