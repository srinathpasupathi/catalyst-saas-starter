# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Multi-tenant starter on Catalyst by Zoho. One Advanced I/O function in `functions/api`, one React app for Slate in `web`.

## Commands

- `npm run setup` installs both parts. Use Node 24 (22 is the minimum).
- `npm test` runs everything. No Catalyst account is needed.
- `npm run dev` and `npm run dev:web` run the app locally with made-up users.
- `catalyst deploy --only functions:api` and `catalyst deploy slate saas-web` deploy. Ask the user first.

## Layout

- `functions/api/app.js`: routes and the membership check. `service.js`: behaviour. `rules.js`: validation and roles.
- `functions/api/catalyst.js`: the only file that uses the SDK.
- `schema.json`: tables and columns. The fake API and a README test read it.
- `dev/fake-catalyst.js`: a local stand-in for the Catalyst API. It accepts only the ZCQL this repo uses. If you write a new kind of query, check it against the ZCQL docs, then teach it to the fake.

## Adding a resource

1. Add the table to `schema.json` and the README. It needs a `workspace_id` column.
2. Add its methods to `tenant()` in `catalyst.js`. Use `scoped()`, `change()` and `remove()`.
3. Add routes under `/workspaces/:ws/` in `app.js`, each with the lowest role allowed.
4. Add sample bodies and an ID to `test/tenancy.test.js`, and update the route count there.

## Don't change these

- Always pass the app to the service class (`new Datastore(app)`, `new UserManagement(app)`), so calls run with the scope you chose. A test checks this.
- Tenant handlers get `tenant`, never the whole store.
- A non-member gets 404, the same as for a missing workspace. Not 403.
- `workspace_id` never comes from a request body and is never updated.
- Free text never goes into ZCQL. Only values that pass `quote()` do.
- App users have no permissions on the tables.
- Keep the order in `switchRole`: change the role, then look for an owner, then undo if there is none. Looking only before the change lets two owners step down together.
- Don't add `Access-Control-*` headers. CORS is set in the Catalyst console.
- Local sign-in stays behind `import.meta.env.DEV`, and `dev/` stays out of `functions/`.

## Catalyst facts this code relies on

- `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` silently picks 0.0.4. Keep the exact pins, and check that the lockfile says 1.x.
- Call `zcAuth.init(req, { scope })` with a scope every time.
- `scope: 'user'` throws `app/AUTH_ERROR` or `app/INVALID_CREDENTIAL` when nobody is signed in.
- Failed calls reject with a plain object `{ statusCode, code, message }`, not an `Error`.
- A duplicate in a unique column fails with `DUPLICATE_VALUE` and status 409.
- The SDK resends a request when the connection drops, writes included. A `DUPLICATE_VALUE` can be about your own row, and an empty result from a conditional update can follow your own success. Read the row back before you decide.
- A SELECT returns at most 300 rows by default and gives no warning.
- Numbers and IDs come back as strings.
- ZCQL `UPDATE` returns the rows it changed. An empty array means that the condition didn't match. A conditional UPDATE is not a lock; use an insert into a unique column when only one caller may win.
- A counter needs a unique column in its table. `Workspaces` and `Projects` have none, so don't put a counter there.
- `LIMIT` counts from 1. The first page is `LIMIT 1,50`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
