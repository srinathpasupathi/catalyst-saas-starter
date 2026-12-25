# Test results

What happened when this version ran on a live Catalyst project. The data was made up.

**Nobody signed in for these tests, and no accounts were created.** So the signed-in flow, the browser token and tenant isolation with real users are not covered here.

## Setup

| | |
| --- | --- |
| Date | 25 December 2026 |
| Environment | Development, India data centre |
| Function | Advanced I/O, `node24` stack, 256 MB |
| CLI | `zcatalyst-cli` 1.27.2 for the function and for Slate |
| Packages | `@zcatalyst/auth` 1.0.1, `datastore` 1.0.0 |

Other tests used the same project at the same time.

## Local tests

```bash
npm run setup
npm test
```

65 passed, 0 failed, on Node 24. With the workspace condition removed on purpose, 46 of the 62 tests at that time failed. With the last-owner check, the paging or the role condition broken, tests failed too.

## Deploy

```bash
catalyst deploy --only functions:api --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy --only slate:saas-web --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
```

Both worked. The web app loaded from Slate, asked Catalyst who is signed in, got a 401 and showed its sign-in page. A request for `/.env.production` on the Slate address got a 403.

## Who gets in

The workspace and project IDs in these requests were real.

```bash
curl -i https://YOUR_PROJECT_DOMAIN/server/api/workspaces/WS/projects
# 401 {"error":"unauthorized","message":"Sign in first"}
```

| Caller, on all 16 routes | Answer |
| --- | --- |
| Nobody signed in | 401 from this code |
| Forged `x-zc-*` identity headers | 401 from this code |
| Made-up token | 401 from Catalyst, `INVALID_TOKEN` |
| Made-up session cookies | 400 from Catalyst |

The project was unchanged afterwards. The table API refused all four tables with a 401, without a sign-in and with the same forged headers. App User had no permissions on them. A new table starts with Select switched on for App User.

## The last owner

The first version kept an `owner_count` and changed it with a conditional UPDATE. A conditional UPDATE is not a lock, so that rule was replaced before this version.

The code changes the role, looks if an owner is left, and undoes the change if not. A temporary function, protected by a key and deleted afterwards, ran that code with made-up user IDs:

| Test | Rounds | Owners left |
| --- | --- | --- |
| 2 owners step down together | 25 | 2 |
| 3 owners step down together | 10 | 3 |
| 20 owners step down together | 8 | 3 to 5 |
| 2 owners leave together | 25 | 1 or 2 |
| 20 owners leave together | 8 | 4 or 5 |
| One steps down, one leaves | 15 | 1 or 2 |
| 2 owners, separate HTTP requests | 25 | 1 or 2 |
| 8 owners, separate HTTP requests | 10 | 4 or 5 |

No round ended without an owner. The price: when two owners step down at the same moment, both are usually refused with a 409 and have to try again.

## Other queries, through the same temporary function

| Test | Result |
| --- | --- |
| The same person added 8 times at once | 1 row |
| One invitation accepted 3 times at once | 1 member. Using it again gave 404 |
| Read, change or delete a project through another workspace | 404 |
| Names with quotes, `<b>` and accents | stored and returned unchanged |
| `%` in an email address | matched only itself, not as a wildcard |

This skips `app.js`, so it doesn't prove the membership check. The local tests do that.

## Found and fixed

- The last-owner rule, as described above. `owner_count` is gone.
- Page 2 of the project list repeated the last row of page 1, because `LIMIT` counts from 1.
- An admin could remove someone who was made an owner at that moment. The delete now checks the role again. This was tested locally only.

## Not tested

Hosted sign-in, public signup, the browser token and its prefix across the two domains, direct table access by a signed-in user, tenant isolation with real users, Security Rules, and Production.
