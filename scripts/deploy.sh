#!/usr/bin/env bash
# Executed on Ubuntu over SSH by GitHub Actions. Configure the existing aaPanel
# PM2 instance in /etc/niyam-bot-deploy.conf; never create a second bot instance.
set -euo pipefail

bundle=${1:?Usage: deploy.sh BUNDLE COMMIT}
commit=${2:?Usage: deploy.sh BUNDLE COMMIT}
[[ "$bundle" =~ ^/tmp/niyam-[0-9]+-[0-9]+\.bundle$ ]] || { echo 'Invalid bundle path'; exit 1; }
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid commit'; exit 1; }
trap 'rm -f -- "$bundle"' EXIT

config=${NIYAM_DEPLOY_CONFIG:-/etc/niyam-bot-deploy.conf}
[[ -r "$config" ]] || { echo "Create $config first; see docs/deployment.md"; exit 1; }
# This file is maintained by the server administrator, outside the repository.
source "$config"
: "${DEPLOY_PATH:?}" "${PM2_USER:?}" "${PM2_HOME:?}" "${PM2_BIN:?}" "${NODE_BIN:?}" "${PM2_NAME:?}"
[[ "$DEPLOY_PATH" = /* && "$DEPLOY_PATH" != / ]] || exit 1
[[ -x "$NODE_BIN" && -x "$PM2_BIN" ]] || { echo 'Check NODE_BIN and PM2_BIN'; exit 1; }
export PATH="$(dirname "$NODE_BIN"):$PATH"

as_pm2() {
  if [[ "$(id -un)" == "$PM2_USER" ]]; then
    env PM2_HOME="$PM2_HOME" "$@" || return $?
  else
    runuser -u "$PM2_USER" -- env PATH="$PATH" PM2_HOME="$PM2_HOME" "$@" || return $?
  fi
}

# Check a running daemon before calling PM2, which otherwise creates a new one.
[[ -f "$PM2_HOME/pm2.pid" ]] || { echo 'PM2 daemon not found; check PM2_HOME'; exit 1; }
daemon_pid=$(cat "$PM2_HOME/pm2.pid")
[[ "$daemon_pid" =~ ^[0-9]+$ ]] && kill -0 "$daemon_pid" || { echo 'PM2 daemon is not running'; exit 1; }

process_info() {
  as_pm2 "$PM2_BIN" jlist | MSYS_NO_PATHCONV=1 "$NODE_BIN" -e '
    let input = "";
    process.stdin.on("data", chunk => input += chunk);
    process.stdin.on("end", () => {
      const [name, dir] = process.argv.slice(1);
      const matches = JSON.parse(input).filter(p => p.name === name);
      if (matches.length !== 1) throw new Error("Expected exactly one matching PM2 process");
      const p = matches[0], env = p.pm2_env;
      if (env.pm_exec_path !== dir + "/src/main.js" || env.pm_cwd !== dir)
        throw new Error("PM2 startup file/run directory does not match deployment path");
      if (env.exec_mode !== "fork_mode" || Number(env.instances || 1) > 1)
        throw new Error("Trading bot must use one fork process");
      console.log([p.pm_id, env.status, env.restart_time || 0].join(" "));
    });
  ' "$PM2_NAME" "$DEPLOY_PATH"
}

read -r process_id status restarts < <(process_info)
# A stopped bot may have been stopped deliberately. Never enable it by deploying.
[[ "$status" == online ]] || { echo 'Bot is not online; start it in aaPanel before enabling deployment'; exit 1; }
cd "$DEPLOY_PATH"
git_repo() { git -c safe.directory="$DEPLOY_PATH" "$@" || return $?; }
git_repo rev-parse --is-inside-work-tree >/dev/null
[[ -f .env ]] || { echo 'Server .env is missing'; exit 1; }
git_repo diff --quiet && git_repo diff --cached --quiet || { echo 'Server has tracked edits; commit or resolve them before deploying'; exit 1; }
previous=$(git_repo rev-parse HEAD)
git_repo fetch --no-tags "$bundle" HEAD
[[ "$(git_repo rev-parse FETCH_HEAD)" == "$commit" ]] || { echo 'Bundle does not match tested commit'; exit 1; }
if git_repo ls-tree -r --name-only "$commit" | grep -Eq '(^|/)(\.env|\.env\.[^/]+|\.niyam-bot-state\.json(\.tmp)?)$'; then
  echo 'Refusing a release containing private environment or runtime state files'
  exit 1
fi

changed=false
rollback() {
  result=$?
  trap - ERR
  if [[ "$changed" == true ]]; then
    echo "Deployment failed; restoring $previous"
    git_repo reset --hard "$previous" || true
    as_pm2 "$PM2_BIN" restart "$process_id" || true
  fi
  exit "$result"
}
trap rollback ERR

# Stop first so a trading cycle never executes a partially updated release.
changed=true
as_pm2 "$PM2_BIN" stop "$process_id"
git_repo reset --hard "$commit"
# No git clean: .env and local risk state must survive deployment and rollback.
as_pm2 "$PM2_BIN" restart "$process_id"
read -r current_id status baseline < <(process_info)
for attempt in {1..5}; do
  sleep 2
  read -r current_id status restarts < <(process_info)
  [[ "$current_id" == "$process_id" && "$status" == online && "$restarts" == "$baseline" ]]
done
if [[ -n "${WEB_HEALTH_URL:-}" ]]; then
  [[ "$WEB_HEALTH_URL" =~ ^http://127\.0\.0\.1:[0-9]+/healthz$ ]] || { echo 'Invalid WEB_HEALTH_URL'; false; }
  curl --fail --silent --show-error --max-time 5 "$WEB_HEALTH_URL" >/dev/null
fi
trap - ERR
echo "Deployed $commit; existing aaPanel process is online. Check application logs for exchange/API errors."
