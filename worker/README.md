# Push server

A small Cloudflare Worker that sends the app's reminders as push notifications while the app is closed.

- The app (index.html) sends this server its push address and the upcoming reminders, with their exact times (Asia/Kuala_Lumpur), whenever they change.
- A cron trigger runs every minute and sends whatever falls due in that minute.
- Storage: one KV namespace bound as `PUSH`. The server makes its own VAPID keys on first use and keeps them there.
- The app finds the server through `push-config.json` at the site root: `{"url":"https://sasmec-push.<subdomain>.workers.dev"}`.

Endpoints: `GET /vapid`, `POST /sub {sub, ev:[{t,title,body}]}`, `POST /unsub {endpoint}`, `POST /test {endpoint}`.

## Deploying

`.github/workflows/push-server.yml` deploys it on every change to `worker/` on main (or run it by hand from the Actions tab).
It needs one repository secret, `CLOUDFLARE_API_TOKEN` (Cloudflare token template "Edit Cloudflare Workers").
It creates the KV namespace and a workers.dev address if missing, deploys, and writes `push-config.json` for the app.
