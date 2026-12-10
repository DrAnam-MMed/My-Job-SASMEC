# Push server

A small Cloudflare Worker that sends the app's reminders as push notifications while the app is closed.

- The app (index.html) sends this server its push address and the upcoming reminders, with their exact times (Asia/Kuala_Lumpur), whenever they change.
- A cron trigger runs every minute and sends whatever falls due in that minute.
- Storage: one KV namespace bound as `PUSH`. The server makes its own VAPID keys on first use and keeps them there.
- The app finds the server through `push-config.json` at the site root: `{"url":"https://sasmec-push.<subdomain>.workers.dev"}`.

Endpoints: `GET /vapid`, `POST /sub {sub, ev:[{t,title,body}]}`, `POST /unsub {endpoint}`, `POST /test {endpoint}`.

## Updating it

Cloudflare dashboard → Workers & Pages → `sasmec-push` → Edit code, paste `src/index.js`, Deploy.
Settings it needs: KV binding `PUSH` → namespace `sasmec-push`; trigger `* * * * *`.
With wrangler instead: put the namespace id in `wrangler.toml` and run `npx wrangler deploy` here.
