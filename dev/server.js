'use strict';

// Runs the function on http://127.0.0.1:3000 against the fake Catalyst API.
// Data lives in memory and is gone when you stop it. Anyone can be any user here,
// so it listens on this machine only. It is never deployed: only functions/ and web/ are.

const http = require('node:http');
const { createFakeCatalyst, catalystHeaders } = require('./fake-catalyst');

const names = ['alice', 'bob', 'carol'];
const users = Object.fromEntries(names.map((name, i) => [name, {
  user_id: String(101 + i), email_id: `${name}@example.com`, first_name: name, last_name: 'Local', status: 'ACTIVE'
}]));

async function main() {
  await createFakeCatalyst({ schema: require('../schema.json'), users }).start();
  const handler = require('../functions/api');
  http.createServer((req, res) => {
    const name = req.headers['x-local-user'];
    Object.assign(req.headers, catalystHeaders(names.includes(name) ? name : undefined));
    handler(req, res);
  }).listen(3000, '127.0.0.1', () => {
    console.log(`API on http://127.0.0.1:3000/server/api. Send the header x-local-user: ${names.join(', ')}.`);
  });
}

main();
