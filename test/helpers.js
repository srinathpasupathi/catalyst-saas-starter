'use strict';

const http = require('node:http');
const { createFakeCatalyst, catalystHeaders } = require('../dev/fake-catalyst');

const person = (n, name) => ({
  user_id: String(500 + n), email_id: `${name}@example.com`, first_name: name, last_name: 'Test', status: 'ACTIVE'
});

// Runs the real function and the real SDK against the fake Catalyst API.
async function startApp() {
  const fake = createFakeCatalyst({
    schema: require('../schema.json'),
    users: {
      alice: person(1, 'alice'),
      amir: person(2, 'amir'),
      anna: person(3, 'anna'),
      bob: person(4, 'bob'),
      gone: { ...person(5, 'gone'), status: 'DISABLED' }
    }
  });
  await fake.start();
  const handler = require('../functions/api');
  const server = http.createServer((req, res) => {
    const token = req.headers['x-test-user'];
    Object.assign(req.headers, catalystHeaders(token));
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  async function call(user, method, path, body, headers = {}) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: {
        ...(user && { 'x-test-user': user }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : undefined };
  }

  async function join(owner, workspaceId, user, role) {
    const invite = await call(owner, 'POST', `/workspaces/${workspaceId}/invitations`, { email: `${user}@example.com`, role });
    const accepted = await call(user, 'POST', '/invitations/accept', { token: invite.body.token });
    if (accepted.status !== 200) throw new Error(`join failed: ${invite.text} ${accepted.text}`);
    const { members } = (await call(owner, 'GET', `/workspaces/${workspaceId}/members`)).body;
    return members.find((m) => m.email === `${user}@example.com`);
  }

  return {
    fake,
    call,
    join,
    stop: async () => { server.close(); server.closeAllConnections(); await fake.stop(); }
  };
}

module.exports = { startApp };
