'use strict';

// A small in-memory stand-in for the Catalyst REST API, so that the tests and
// `npm run dev` run the real @zcatalyst SDK without a Catalyst project.
//
// It is my approximation, not an official emulator. It covers the calls this repo
// makes and the documented ZCQL syntax they use. It refuses anything else.
// Apart from DUPLICATE_VALUE, the error codes and messages in here are made up.
//
// LIMIT counts from 1 here, as on a live project (measured on 25 December 2026).
// Updates are deliberately not atomic: an UPDATE or DELETE picks its rows, waits a moment and
// then writes. So a test fails if the code uses a conditional UPDATE as a lock, or keeps a
// counter in a table that has no unique column.

const http = require('node:http');

const PROJECT = '1000';
const ADMIN_TOKEN = 'local-admin-token';

function createFakeCatalyst({ schema, users }) {
  const tables = Object.fromEntries(Object.keys(schema).map((name) => [name, []]));
  const cache = new Map();
  const log = [];
  const faults = [];
  let lastId = 7000;

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      Object.assign(this, { status, code });
    }
  }
  const bad = (message) => { throw new ApiError(400, 'INVALID_INPUT', message); };

  function checkRow(name, row, existing) {
    const columns = schema[name] || bad(`No such table: ${name}`);
    for (const [column, value] of Object.entries(row)) {
      if (column === 'ROWID') continue;
      const rule = columns[column] || bad(`No such column: ${name}.${column}`);
      if (rule.type === 'BigInt' && !/^-?\d{1,19}$/.test(String(value))) bad(`${column} is not a BigInt`);
      if (rule.type === 'Var Char' && (typeof value !== 'string' || value.length > 255)) bad(`${column} is not a Var Char`);
      if (rule.type === 'Text' && (typeof value !== 'string' || value.length > 10000)) bad(`${column} is not a Text`);
      if (rule.unique && tables[name].some((other) => other !== existing && other[column] === String(value))) {
        throw new ApiError(409, 'DUPLICATE_VALUE', `Duplicate value for ${column}`);
      }
    }
    for (const [column, rule] of Object.entries(columns)) {
      if (!existing && rule.mandatory && (row[column] === undefined || row[column] === '')) bad(`${column} is mandatory`);
    }
  }
  const asStrings = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? null : String(v)]));

  function insert(name, rows) {
    return rows.map((row) => {
      checkRow(name, row);
      const saved = { ROWID: String(++lastId), ...asStrings(row) };
      tables[name].push(saved);
      return { ...saved };
    });
  }
  function update(name, rows) {
    return rows.map((row) => {
      const saved = tables[name].find((other) => other.ROWID === String(row.ROWID)) || bad('No such row');
      checkRow(name, row, saved);
      return { ...Object.assign(saved, asStrings(row)) };
    });
  }
  function remove(name, id) {
    const index = tables[name].findIndex((row) => row.ROWID === id);
    if (index < 0) bad('No such row');
    return tables[name].splice(index, 1)[0];
  }

  const moment = () => new Promise((resolve) => { setTimeout(resolve, 5); });
  const columnsOf = (name) => ({ ROWID: { type: 'BigInt' }, ...(schema[name] || bad(`No such table: ${name}`)) });

  // Conditions joined by AND. Values are in single quotes, numbers may be bare.
  function matcher(name, where) {
    const known = columnsOf(name);
    const tests = (where ? where.split(' AND ') : []).map((condition) => {
      const [, left, operator, right] = /^(\w+) (=|>=|IN) (.+)$/.exec(condition) || bad(`Bad condition: ${condition}`);
      if (!known[left]) bad(`No such column: ${name}.${left}`);
      if (operator === 'IN') {
        if (!/^\('[^']*'(,'[^']*')*\)$/.test(right)) bad(`Bad list: ${right}`);
        const values = right.slice(2, -2).split("','");
        return (row) => values.includes(row[left]);
      }
      const [, quoted, bare] = /^(?:'([^']*)'|(\d+))$/.exec(right) || bad(`Bad value: ${right}`);
      const value = quoted ?? bare;
      return operator === '=' ? (row) => row[left] === value : (row) => Number(row[left]) >= Number(value);
    });
    return (row) => tests.every((test) => test(row));
  }

  // SELECT: all columns, ORDER BY one column. UPDATE: one assignment. DELETE needs a condition.
  async function query(sql) {
    const removal = /^DELETE FROM (\w+) WHERE (.+)$/.exec(sql);
    if (removal) {
      const [, name, where] = removal;
      const picked = tables[name].filter(matcher(name, where));
      await moment();
      const there = picked.filter((row) => tables[name].includes(row));
      for (const row of there) remove(name, row.ROWID);
      return [{ [name]: { DELETED_ROWS_COUNT: there.length } }];
    }
    const change = /^UPDATE (\w+) SET (\w+) = (.+?) WHERE (.+)$/.exec(sql);
    if (change) {
      const [, name, target, value, where] = change;
      const step = new RegExp(`^${target} ([+-]) (\\d+)$`).exec(value);
      const [, text] = step ? [] : /^'?([^']*)'?$/.exec(value) || bad(`Bad value: ${value}`);
      const picked = tables[name].filter(matcher(name, where)).map((row) => [row, row[target]]);
      const hasUnique = Object.values(schema[name]).some((rule) => rule.unique);
      await moment();
      return picked.filter(([row]) => tables[name].includes(row)).map(([row, before]) => {
        const next = step ? String(Number(hasUnique ? row[target] : before) + Number(step[1] + step[2])) : text;
        return { [name]: update(name, [{ ROWID: row.ROWID, [target]: next }])[0] };
      });
    }
    const match = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (\w+) (ASC|DESC))? LIMIT (\d+),(\d+)$/.exec(sql);
    if (!match) bad(`This fake does not understand: ${sql}`);
    const [, columns, name, where, orderBy, direction, offset, limit] = match;
    const known = columnsOf(name);
    const column = (c) => (known[c] ? c : bad(`No such column: ${name}.${c}`));
    if (Number(limit) > 300) bad('LIMIT is above 300');
    let rows = tables[name].filter(matcher(name, where));

    if (columns !== '*') bad('This fake only knows SELECT *');
    if (orderBy) {
      const sign = direction === 'ASC' ? 1 : -1;
      const by = column(orderBy);
      rows = rows.map((row, i) => [row, i]).sort(([a, i], [b, j]) => {
        const difference = known[by].type === 'BigInt' ? Number(a[by]) - Number(b[by]) : a[by].localeCompare(b[by]);
        return sign * (difference || i - j);
      }).map(([row]) => row);
    }
    const start = Math.max(Number(offset), 1) - 1;
    return rows.slice(start, start + Number(limit)).map((row) => ({ [name]: { ...row } }));
  }

  function handle(method, path, params, body, token) {
    if (path === '/project-user/current') {
      return users[token] || (() => { throw new ApiError(401, 'INVALID_TOKEN', 'Unknown user token'); })();
    }
    // Tables and cache are closed to app users, as the README tells you to set them up.
    if (token !== ADMIN_TOKEN) throw new ApiError(403, 'NO_ACCESS', 'Needs admin scope');
    if (path === '/query' && method === 'POST') return query(body.query);
    if (path === '/cache') {
      if (method === 'GET') {
        const entry = cache.get(params.get('cacheKey'));
        const live = entry && entry.until > Date.now();
        return { cache_name: params.get('cacheKey'), cache_value: live ? entry.value : null };
      }
      if (method === 'DELETE') { cache.delete(params.get('cacheKey')); return {}; }
      if (body.cache_name.length > 50 || !body.cache_value) bad('Bad cache item');
      cache.set(body.cache_name, { value: body.cache_value, until: Date.now() + (body.expiry_in_hours || 48) * 3600e3 });
      return { cache_name: body.cache_name, cache_value: body.cache_value };
    }
    const [, name, id] = /^\/table\/(\w+)\/row(?:\/(\d+))?$/.exec(path) || bad(`Unknown path: ${path}`);
    if (!tables[name]) bad(`No such table: ${name}`);
    if (method === 'POST') return insert(name, body);
    if (method === 'PATCH') return update(name, body);
    if (method === 'DELETE' && id) return remove(name, id);
    return bad(`Unknown call: ${method} ${path}`);
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(`/baas/v1/project/${PROJECT}`, '');
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    const token = String(req.headers.authorization || '').replace('Zoho-oauthtoken ', '');
    const call = { method: req.method, path, body, token };
    log.push(call);
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: status < 300 ? 'success' : 'failure', data }));
    };
    const faultIndex = faults.findIndex((fault) => fault.when(call));
    const fault = faultIndex < 0 ? null : faults.splice(faultIndex, 1)[0];
    try {
      if (fault && !fault.after && !fault.drop) throw new ApiError(500, 'FAKE_FAULT', 'Injected fault');
      const data = await handle(req.method, path, url.searchParams, body, token);
      if (fault?.drop) return req.socket.destroy();
      if (fault) throw new ApiError(500, 'FAKE_FAULT', 'Injected fault after the write');
      send(200, data);
    } catch (err) {
      send(err.status || 500, { error_code: err.code || 'FAKE_BUG', message: err.message });
    }
  });

  return {
    tables,
    cache,
    log,
    insert: (name, row) => insert(name, [row])[0],
    // Make the next matching call fail. With after: true the write happens first, then
    // the call answers with an error. With drop: true the write happens, then the
    // connection breaks, and the SDK sends the same request again.
    failNext: (when, { after = false, drop = false } = {}) => faults.push({ when, after, drop }),
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      // The SDK reads this variable when it builds the API address.
      process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
    },
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); })
  };
}

// The headers that Catalyst puts on a request before your function sees it.
// Without a user token, this is what a visitor who isn't signed in looks like.
function catalystHeaders(userToken) {
  return {
    'x-zc-projectid': PROJECT,
    'x-zc-project-key': 'local',
    'x-zc-environment': 'Development',
    'x-zc-admin-cred-type': 'token',
    'x-zc-admin-cred-token': ADMIN_TOKEN,
    'x-zc-user-type': userToken ? 'user' : 'admin',
    ...(userToken && { 'x-zc-user-cred-type': 'token', 'x-zc-user-cred-token': userToken })
  };
}

module.exports = { createFakeCatalyst, catalystHeaders };
