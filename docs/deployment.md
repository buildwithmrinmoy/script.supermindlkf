# Automatic deployment to aaPanel

Pushes to `main`, including merged pull requests, run the tests and then deploy.
Pull requests run tests only. You can also select **Actions → Test and deploy →
Run workflow** on `main`. Deployment stays disabled until setup is complete.

The workflow deploys the exact tested commit over SSH. It updates the existing
clone at `/www/niyam-bot/script.supermindlkf` and restarts the existing aaPanel
PM2 process. It preserves the server `.env` and ignored risk state and never
creates an extra trading process. The optional public status website is described below.

## 1. Find your existing PM2 settings

Start the bot in aaPanel in dry-run mode first. Fix exchange whitelist errors
separately; an online process does not prove the exchange accepted requests.

In the aaPanel terminal, run:

```bash
ps -eo user,pid,args | grep '[P]M2.*God Daemon'
command -v node
command -v pm2
```

The first command shows the PM2 daemon owner and usually its home directory in
parentheses. Use the daemon associated with this project's Node version in
**PM2 Monitor**. The Node and PM2 paths must match that instance. If `pm2` is
not on PATH, look under your installed Node version's `bin` directory in
`/www/server/nodejs/`. Do not install a separate PM2 instance.

Create `/etc/niyam-bot-deploy.conf` using the following template. Replace all
example values with those shown by your server and PM2 Monitor:

```bash
DEPLOY_PATH=/www/niyam-bot/script.supermindlkf
PM2_USER=www
PM2_HOME=/path/to/existing/pm2/home
PM2_BIN=/www/server/nodejs/v24.24.0/bin/pm2
NODE_BIN=/www/server/nodejs/v24.24.0/bin/node
PM2_NAME=script.supermindlkf
```

Protect the configuration:

```bash
chown root:root /etc/niyam-bot-deploy.conf
chmod 600 /etc/niyam-bot-deploy.conf
```

The deployment script requires a running PM2 daemon and exactly one online
fork process with the configured name, startup file and run directory. If the
bot is stopped intentionally, deployment fails rather than starting it.

## 2. Create an SSH key for GitHub Actions

This setup uses root SSH access to switch to aaPanel's PM2 user when needed.
The private key grants server access: store it only as a GitHub Actions secret,
and limit repository write/admin access to trusted maintainers. For stricter
access, use a dedicated deploy account with a restricted deployment command.

On the server, generate a dedicated key (do not overwrite an existing key):

```bash
ssh-keygen -t ed25519 -f /root/niyam-actions -C github-actions-niyam -N ''
install -d -m 700 /root/.ssh
cat /root/niyam-actions.pub >> /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
```

Read `/root/niyam-actions` privately and copy the entire private key into the
GitHub secret below. Never commit it. After storing it securely, remove the
private copy from the server; keep the public entry in `authorized_keys`.

The SSH port is normally `22`, not the aaPanel browser port `25279`. If SSH is
restricted by a firewall, the GitHub-hosted runner needs a permitted route.

Get the SSH host public key from the server itself:

```bash
awk '{print "107.174.64.155 " $1 " " $2}' /etc/ssh/ssh_host_ed25519_key.pub
```

Use the result for `DEPLOY_KNOWN_HOSTS`. For a nondefault SSH port, replace the
first field with `[107.174.64.155]:PORT`. This pins the host key rather than
trusting a key scanned over the network during deployment.

## 3. Configure GitHub

Open **Settings → Secrets and variables → Actions** in the repository.

Under **Secrets**, add:

| Name | Value |
| --- | --- |
| `DEPLOY_HOST` | `107.174.64.155` |
| `DEPLOY_USER` | `root` |
| `DEPLOY_SSH_KEY` | Entire dedicated SSH private key, including BEGIN/END lines |
| `DEPLOY_KNOWN_HOSTS` | Host-key line from the previous step |

Under **Variables**, add:

| Name | Value |
| --- | --- |
| `DEPLOY_PORT` | `22`, or your actual SSH port |
| `DEPLOY_ENABLED` | `true`, only after server setup is complete |

Exchange API credentials belong in the server `.env`, not in these secrets.
Keep `DRY_RUN=true` and `PLACE_NEW_ORDER=false` while verifying deployment.

## 4. Run the first deployment

Open **Actions → Test and deploy → Run workflow → main**. Inspect both jobs.
Later pushes and merges into `main` deploy automatically after tests pass.
Disable deployment by setting `DEPLOY_ENABLED` to `false`.

Tracked server files must be clean: the workflow refuses to overwrite local
tracked edits. `.env` and ignored runtime state are left in place. Deployment
uses a Git bundle, so no GitHub token or repository deploy key is needed on
the production server. Do not run aaPanel Git pulls concurrently with this
workflow. Its Git Manager may retain old remote tracking information because
the workflow imports the tested commit directly.

A failed restart restores the prior code and attempts to restart it. The
workflow checks for an online process without restarts for ten seconds; it
does not place trades or verify authenticated exchange access. An application
that logs API errors while staying alive may still pass this process check.

The project currently has no npm dependencies. If dependencies are added,
extend deployment to install the locked production dependencies before
restarting.


## Public status website

The existing bot process can serve a read-only runtime page without starting
a second trading process. Add to the server's private `.env`:

```dotenv
WEB_HOST=127.0.0.1
WEB_PORT=3000
```

These values are optional; without WEB_PORT the bot keeps its CLI-only behavior.
The page exposes execution mode and cycle status, with no credentials, account
details, logs, file access, or trading controls. An exchange-cycle error is shown
as "Needs attention"; an HTTP 200 is only proof the web service is available.

Nginx on this server uses `scripts/nginx.conf` and
`scripts/nginx-proxy.conf` (installed as the referenced snippet). It forwards
only the status page and its endpoints to the loopback Node listener.
Keep the repository outside the public document root.

Add this to `/etc/niyam-bot-deploy.conf` to make a failed website health check
roll back a deployment:

```bash
WEB_HEALTH_URL=http://127.0.0.1:3000/healthz
```

The VPS is `107.174.64.155`. The DNS A record for
`supermindlkf.in.shreesaisamiti.in` must point there. In the
`shreesaisamiti.in` DNS zone the record name is `supermindlkf.in`.
Remove any conflicting AAAA record if the VPS has no configured IPv6 route.

While DNS is pending, verify the site at `http://107.174.64.155/`.
After public DNS resolves to the VPS, issue HTTPS and enable renewal:

```bash
certbot --nginx -d supermindlkf.in.shreesaisamiti.in --redirect
systemctl status certbot.timer
```

The system Nginx configuration lives under `/etc/nginx`; the bot process
remains managed by aaPanel's existing PM2 instance. Do not install a second
web server on ports 80/443 while this Nginx instance is running.