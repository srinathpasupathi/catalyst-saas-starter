# The prompt

Open this folder in Claude Code, Codex or Cursor, fill in the last line, and paste this:

```text
Set up this multi-tenant starter in my own Catalyst project. Read README.md and AGENTS.md first.

1. Check that I have Node 22 or later, and that the Catalyst CLI is installed and logged in.
   If not, tell me what to run and wait.
2. Run `npm run setup` and `npm test`. Stop if a test fails.
3. Show me my Catalyst projects and ask which one to use. Don't pick one for me.
4. Run `catalyst init` for that project. Keep the existing catalyst.json, functions and web folders.
5. The four tables in schema.json have to exist. Create them if you have a tool for it, otherwise give me
   the exact console steps. Match the names, types, mandatory and unique settings.
6. Make sure the App User role has no Select, Insert, Update or Delete permission on any of the four tables.
   This keeps the tenants apart, so don't go on until I confirm it.
7. Tell me how to set up Hosted Authentication, and ask if I want Public Signup.
8. Show me what will be deployed and ask before you deploy. Then run `catalyst deploy --only functions:api`.
9. Copy web/.env.example to web/.env.production and put the function URL in it.
   Ask again, then run `catalyst deploy --only slate:saas-web`.
10. Tell me how to add the Slate domain under Authorized Domains with CORS on.
11. Test it with two accounts: each makes a workspace, and neither can open the other's by its ID.
    I'll do the sign-ins.

After that, replace the sample "projects" with: <write what your product stores>
```
