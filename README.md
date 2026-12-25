# Multi-tenant SaaS starter on Catalyst by Zoho

A starter for a multi-tenant web app on [Catalyst by Zoho](https://catalyst.zoho.com/): sign-in, workspaces, roles, invitations and one sample resource, with tests that try to read and change another tenant's data through every endpoint.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

**Not tested live yet: anything that needs a sign-in.** The hosted sign-in, the browser token between the two domains, and the tenant isolation tests with real signed-in users have only run locally, against a stand-in. What did run on a live project is under [Status](#status). Test with two accounts of your own before you put customer data in.

## What it does

- People sign in with Catalyst Authentication and create workspaces.
- Each member of a workspace is an owner, an admin or a member.
- Owners and admins invite people with a link. The link works once, for 7 days, for one email address.
- Each workspace has projects. Replace them with whatever your product is about.

| | Member | Admin | Owner |
| --- | --- | --- | --- |
| See members, see and edit projects, leave | yes | yes | yes |
| Delete projects, rename the workspace | | yes | yes |
| Invite and remove members | | yes | yes |
| Invite and remove admins, change roles | | | yes |

## How it fits together

```text
web/  React + Vite, on Slate
  |   Authorization: a short-lived token from Catalyst Authentication
  v
functions/api/  one Advanced I/O function
  index.js     entry point
  app.js       routes, and the membership check that runs before every tenant route
  service.js   what each route does
  rules.js     validation and roles
  catalyst.js  the only file that uses the SDK
  |
  v
Data Store: Workspaces, Members, Invitations, Projects
```

## How tenants are kept apart

1. The workspace ID is in the URL, and the server never trusts it. `app.js` looks up the caller's membership in that workspace before the handler runs.
2. The handler gets a `tenant` object instead of the database. Every read through it has `workspace_id = '...'` in the query. To update or delete a row, it first has to find that row inside the workspace.
3. If you aren't a member, you get the same 404 as for a workspace that doesn't exist.
4. The browser can't go around the function, because app users have no permissions on the tables (step 3 of the setup).

`test/tenancy.test.js` goes through the route list. Every tenant route is tested against a stranger, against an ID from another workspace, and without a sign-in. A new route that takes a body fails the tests until you add a sample body for it.

## Try it on your machine

You need Node.js 22 or later. I use 24. You don't need a Catalyst account for this part.

```bash
npm run setup      # installs functions/api and web
npm test
npm run dev        # the function, on port 3000
npm run dev:web    # the web app, in a second terminal
```

Open the address that Vite prints and pick a user. To accept an invitation as someone else, open the link in a private window.

This runs the real function and the real SDK against `dev/fake-catalyst.js`, a small in-memory stand-in that I wrote. It isn't an official emulator, and it forgets everything when you stop it.

## Set it up on Catalyst

The quickest way is to open the repo in Claude Code, Codex or Cursor and paste the prompt from [PROMPT.md](PROMPT.md).

To do it yourself, you need a Catalyst project and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

2. In the console, open **CloudScale > Data Store** and create these four tables. Use exactly these names. `schema.json` has the same list.

   **Workspaces**: one row per workspace

   | Column | Type | Mandatory | Unique |
   | --- | --- | --- | --- |
   | `workspace_name` | Var Char | yes | no |
   | `created_by` | Var Char | yes | no |
   | `created_ms` | BigInt | yes | no |

   **Members**: who is in which workspace

   | Column | Type | Mandatory | Unique |
   | --- | --- | --- | --- |
   | `member_key` | Var Char | yes | yes |
   | `workspace_id` | Var Char | yes | no |
   | `user_id` | Var Char | yes | no |
   | `member_email` | Var Char | yes | no |
   | `member_role` | Var Char | yes | no |
   | `created_ms` | BigInt | yes | no |

   **Invitations**: open invitations, with the hash of each token

   | Column | Type | Mandatory | Unique |
   | --- | --- | --- | --- |
   | `invite_key` | Var Char | yes | yes |
   | `token_hash` | Var Char | yes | yes |
   | `workspace_id` | Var Char | yes | no |
   | `invite_email` | Var Char | yes | no |
   | `invite_role` | Var Char | yes | no |
   | `invited_by` | Var Char | yes | no |
   | `expires_ms` | BigInt | yes | no |

   **Projects**: the sample resource

   | Column | Type | Mandatory | Unique |
   | --- | --- | --- | --- |
   | `workspace_id` | Var Char | yes | no |
   | `project_name` | Var Char | yes | no |
   | `project_notes` | Text | no | no |
   | `project_status` | Var Char | yes | no |
   | `created_by` | Var Char | yes | no |
   | `created_ms` | BigInt | yes | no |
   | `updated_ms` | BigInt | yes | no |

3. **Don't skip this one.** For each table, open **Scopes & Permissions** and clear Select, Insert, Update and Delete for the **App User** role ([docs](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/)). The function uses admin scope, so it doesn't need them. In the live test, a new table had Select switched on for App User. If you leave that on, a signed-in user may be able to read the tables directly and see every tenant.

4. Open **CloudScale > Authentication**, set up **Hosted Authentication**, and turn on **Public Signup** if people should be able to register themselves ([docs](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/native-catalyst-authentication/hosted-authentication-type/configure-hosted-authentication/)).

5. Deploy the function. It prints the function's URL.

   ```bash
   npm run setup
   npm test
   catalyst deploy --only functions:api
   ```

6. Tell the web app where the function is, then deploy it.

   ```bash
   cp web/.env.example web/.env.production    # then put your function URL in it
   catalyst deploy slate saas-web
   ```

   This waits for the build and shows its log. Read the end of it: `--only slate:` also reports success when the build fails.

7. The web app and the function have different domains. In **Authentication > Whitelisting > Authorized Domains**, add the Slate domain and turn on CORS ([docs](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/whitelisting/authorized-domains/implementation/)). The code sends no CORS headers of its own.

8. Optional: in [Security Rules](https://docs.catalyst.zoho.com/en/serverless/help/security-rules/implementation/), set `authentication` to `required` for the function. The function checks the user itself either way.

## The API

Send `Content-Type: application/json` with every body. `TOKEN` is what `generateAuthToken('functions')` returns in the browser.

```bash
API=https://YOUR_PROJECT_DOMAIN/server/api
AUTH="Authorization: Zoho-oauthtoken TOKEN"
JSON="Content-Type: application/json"

curl -H "$AUTH" $API/me
curl -H "$AUTH" -H "$JSON" -d '{"name":"Acme"}' $API/workspaces
curl -H "$AUTH" -H "$JSON" -d '{"name":"Website","notes":"Launch in May"}' $API/workspaces/WS/projects
curl -H "$AUTH" "$API/workspaces/WS/projects?page=1"
curl -H "$AUTH" -H "$JSON" -X PATCH -d '{"status":"done"}' $API/workspaces/WS/projects/ID
curl -H "$AUTH" -H "$JSON" -d '{"email":"sam@example.com","role":"member"}' $API/workspaces/WS/invitations
curl -H "$AUTH" -H "$JSON" -d '{"token":"TOKEN_FROM_THE_LINK"}' $API/invitations/accept
```

Against `npm run dev`, use `API=http://127.0.0.1:3000/server/api` and `AUTH="x-local-user: alice"`.

| Method | Path | Lowest role |
| --- | --- | --- |
| GET | `/me` | signed in |
| POST | `/workspaces` | signed in |
| POST | `/invitations/accept` | signed in, with the invited email address |
| GET | `/workspaces/:ws` | member |
| PATCH | `/workspaces/:ws` | admin |
| GET | `/workspaces/:ws/members` | member |
| PATCH | `/workspaces/:ws/members/:id` | owner |
| DELETE | `/workspaces/:ws/members/:id` | member to leave, otherwise see the role table |
| GET, POST | `/workspaces/:ws/invitations` | admin |
| DELETE | `/workspaces/:ws/invitations/:id` | admin |
| GET, POST | `/workspaces/:ws/projects` | member |
| GET, PATCH | `/workspaces/:ws/projects/:id` | member |
| DELETE | `/workspaces/:ws/projects/:id` | admin |

Errors look like `{"error":"not_found","message":"Not found"}`.

## Things that can catch you out

- **On Node 20, npm quietly installs an old SDK.** `npm install @zcatalyst/auth` gives you 0.0.4 instead of 1.0.1, because the 1.x packages ask for Node 22 or later. This repo pins the exact versions and runs on the `node24` stack.
- **Always pass the app to the service class** (`new Datastore(app)`), so calls run with the scope you chose. A test checks for this.
- **Pass a scope to `zcAuth.init` every time.** Without one, version 1.0.1 uses the caller's type instead of admin.
- **`LIMIT` in ZCQL counts from 1.** `LIMIT 0,50` and `LIMIT 1,50` returned the same rows in the live test. Paging from 0 shows one row twice.
- **Data Store permissions are per table and role.** They can't say "only this tenant's rows". That's why the function uses admin scope and does the check itself.
- **A query stops at 300 rows by default, without an error.** `selectAll` in `catalyst.js` keeps asking until it has them all. Page anything that can grow.
- **The SDK sends a request again when the connection drops, writes included.** In a local test, one `insertRow` went out three times. Members and invitations have a unique column, so they can't double. A project can.
- **There are no transactions in this code.** Creating a workspace writes two rows. If the second write fails, the code deletes the first. If that also fails, a workspace stays behind that nobody can open.
- **A conditional `UPDATE` is not a lock.** If only one caller may win, use an insert into a unique column. Members and invitations work that way.
- **Think before you add a counter.** Put it in a table that has a unique column, and keep that column: the counter depends on it. `Workspaces` and `Projects` have none.
- **The last owner can't leave, but two owners who step down at the same moment may both be refused.** The code changes the role, looks if an owner is left, and undoes the change if not. In 126 live rounds with 2 to 20 owners stepping down together, none ended without an owner. With 2 owners, both were usually told to try again. This isn't a transaction: if the function also dies between the change and the undo, a workspace could be left without an owner. The same can happen if an admin removes someone at the very moment that person is made an owner, while the only other owner steps down. That case was not tested live. Set `member_role` to `owner` in the console to repair it.
- **Two people who edit the same project overwrite each other.** The last save wins.
- **No email is sent.** The inviter copies the link. You could add [Catalyst Mail](https://docs.catalyst.zoho.com/en/cloud-scale/help/mail/introduction/).
- **Some email addresses are refused.** Values that go into ZCQL are limited to a safe set of characters, so an address with an apostrophe can't be invited.
- **The CLI uploads everything in `web/` except a few folders, and `.env` files are not on that list.** Don't keep secrets there.

## What's missing

Billing, deleting a workspace, an audit log and rate limits. For rate limits, look at throttling in [API Gateway](https://docs.catalyst.zoho.com/en/cloud-scale/help/api-gateway/key-concepts/).

## When not to use this

- Your app has one company's data in it. You don't need tenants, so skip the extra checks.
- Your customers' contracts ask for a separate database each. Here, all tenants share the same tables.
- You need several writes to succeed or fail together. This code can only clean up after itself.

## Status

**Deployed and partly tested on 25 December 2026 in the Development environment** (India data centre, Node 24 stack). [RESULTS.md](RESULTS.md) has the commands and the numbers.

- **Run live:** all 16 routes refuse a visitor, a made-up token and forged identity headers. The four tables refuse direct access without a sign-in. The web app loaded from Slate and showed its sign-in page.
- **Run live, but without a sign-in:** the queries behind workspaces, members, invitations and projects, a project ID from another workspace, and owners stepping down at the same moment. A temporary test function called the same code with made-up user IDs, so the membership check in `app.js` wasn't part of it.
- **Tested locally only:** the signed-in API, the roles, and one tenant trying to reach another's data through every route. 65 automated tests run the function and the real `@zcatalyst` packages on Node 24 against the stand-in in `dev/`.
- **Not tested:** the hosted sign-in page, public signup, the browser token and its prefix across the two domains, direct table access by a signed-in user, Security Rules, and the Production environment.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals): submit, approve and reject expenses with an audit trail
- [catalyst-helpdesk](https://github.com/srinathpasupathi/catalyst-helpdesk): tickets, replies and internal notes
- [catalyst-appointment-booking](https://github.com/srinathpasupathi/catalyst-appointment-booking): take bookings without double booking
- [catalyst-feedback-board](https://github.com/srinathpasupathi/catalyst-feedback-board): collect ideas and votes from visitors

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
