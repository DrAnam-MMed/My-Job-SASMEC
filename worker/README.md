# Push server

A small Cloudflare Worker that sends the app's reminders as push notifications while the app is closed.

- The app (index.html) sends this server its push address and the upcoming reminders, with their exact times (Asia/Kuala_Lumpur), whenever they change.
- A cron trigger runs every minute and sends whatever falls due in that minute.
- Storage: one KV namespace bound as `PUSH`. The server makes its own VAPID keys on first use and keeps them there.
- The app finds the server through `push-config.json` at the site root: `{"url":"https://sasmec-push.<subdomain>.workers.dev"}`.

Endpoints: `GET /vapid`, `POST /widget {key, days, ics, me}` (or `{key, off:1}`), `GET /w/<key>` (widget data), `GET /cal/<key>.ics` (calendar feed), `POST /sub {sub, ev:[{t,title,body}], rl}`, `POST /unsub {endpoint}`, `POST /test {endpoint}`, `POST /roster {link, have, now}`.

## Morning roster (roster.js, onedrive.js)

- The app sends its OneDrive roster link to `POST /roster`. The server downloads the file without signing in (OneDrive's public shares API, then the anonymous token OneDrive's web page uses, then the link with `download=1`), keeps the newest copy in KV and returns it when the app's copy (`have`) is older.
- Every day from 8:00 AM Malaysia time the timer downloads each link again (retrying about hourly if it fails). If the file changed it sends a "Roster updated" push to phones whose `/sub` carried that link's id (`rl`).
- Each person's app sends its own link, so everyone gets their own roster (up to 200 links; a link nobody has asked about for 40 days is dropped). Up to 8 downloads per 5-minute timer run.
- The file is only returned to a caller that sends the same link, and the link itself is never stored in the repository.

## Deploying

`.github/workflows/push-server.yml` deploys it on every change to `worker/` on main (or run it by hand from the Actions tab).
It needs one repository secret, `CLOUDFLARE_API_TOKEN` (Cloudflare token template "Edit Cloudflare Workers").
It creates the KV namespace and a workers.dev address if missing, deploys, and writes `push-config.json` for the app.
