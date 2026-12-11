# How work goes live

## Branches
- `main` is the live site (www.webbleads.com). Whatever is on `main` is live.
- Every new piece of work starts on its own new branch, cut from the latest `main`. In a Claude Code
  session, use the branch the session assigns (`claude/...`).
- Never commit or push to `fieldquote-convex`. It is retired: `main` has all of it, but a push there
  still deploys the backend to the live site.

## Going live
1. Build on the work branch and push it.
2. Tell the owner in a few plain lines what changed, and share the branch's Vercel preview link.
3. Ask once, at the end, one short question that lists what would go live.
4. Only after a clear yes for that change ("yes, put it live"), open a pull request into `main`
   and merge it. "Looks good" is not a yes. One yes covers only the change it was asked about.

## The preview only shows screen changes
- A branch's Vercel preview talks to the one shared Convex backend, the same one the live site uses.
- Backend changes (`apps/web/convex/**`) can't be seen on a preview until the backend is deployed,
  and deploying it changes the live site too. Say so before the owner looks for one on the preview.
- `.github/workflows/convex-deploy.yml` deploys the backend when backend files change on `main`
  (or when it is run by hand from the Actions tab). Running it by hand also needs the owner's yes.

## Talking with the owner
- The owner is not technical and often works from an iPad. Keep replies short and in plain words.
  No git or branch talk unless asked.
- If new requests come in before the go-live question is answered, bundle them and keep a single
  question at the end.
