#!/usr/bin/env bash
# Local Git repositories and a fake PM2: no SSH, exchange access or real process changes.
set -euo pipefail
script_dir=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
bundle="/tmp/niyam-$$-1.bundle"
trap 'rm -rf -- "$fixture"; rm -f -- "$bundle"' EXIT
export TEST_FIXTURE="$fixture"
export PATH="$fixture/bin:$PATH"
mkdir -p "$fixture/source/src" "$fixture/home" "$fixture/bin"
printf '%s\n' "$$" > "$fixture/home/pm2.pid"
printf 'online' > "$fixture/status"
git -C "$fixture/source" init -q
git -C "$fixture/source" config user.email deploy-test@example.invalid
git -C "$fixture/source" config user.name Deployment-test
printf '.env\n.niyam-bot-state.json\n' > "$fixture/source/.gitignore"
printf 'old code\n' > "$fixture/source/src/main.js"
git -C "$fixture/source" add .
git -C "$fixture/source" commit -qm old
old=$(git -C "$fixture/source" rev-parse HEAD)
git clone -q "$fixture/source" "$fixture/server"
printf 'private-environment\n' > "$fixture/server/.env"
printf 'persistent-risk-state\n' > "$fixture/server/.niyam-bot-state.json"
printf 'new code\n' > "$fixture/source/src/main.js"
git -C "$fixture/source" commit -qam new
new=$(git -C "$fixture/source" rev-parse HEAD)

cat > "$fixture/bin/pm2" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  jlist)
    printf '[{"name":"test-bot","pm_id":7,"pm2_env":{"pm_exec_path":"%s/server/src/main.js","pm_cwd":"%s/server","exec_mode":"fork_mode","instances":1,"status":"%s","restart_time":0}}]\n' "$TEST_FIXTURE" "$TEST_FIXTURE" "$(cat "$TEST_FIXTURE/status")"
    ;;
  stop) printf stopped > "$TEST_FIXTURE/status" ;;
  restart)
    if [[ -f "$TEST_FIXTURE/fail-next-restart" ]]; then
      rm "$TEST_FIXTURE/fail-next-restart"
      exit 1
    fi
    printf online > "$TEST_FIXTURE/status"
    ;;
  *) exit 1 ;;
esac
MOCK
# Avoid real waiting in these tests.
printf '#!/usr/bin/env bash\nexit 0\n' > "$fixture/bin/sleep"
chmod +x "$fixture/bin/pm2" "$fixture/bin/sleep"
cat > "$fixture/config" <<CONFIG
DEPLOY_PATH='$fixture/server'
PM2_USER='$(id -un)'
PM2_HOME='$fixture/home'
PM2_BIN='$fixture/bin/pm2'
NODE_BIN='$(command -v node)'
PM2_NAME=test-bot
CONFIG
export NIYAM_DEPLOY_CONFIG="$fixture/config"

release() { git -C "$fixture/source" bundle create "$bundle" HEAD; }
head_is() { [[ "$(git -C "$fixture/server" rev-parse HEAD)" == "$1" ]]; }
reject() {
  if bash "$script_dir/scripts/deploy.sh" "$bundle" "$new"; then
    echo 'Expected deployment failure'; exit 1
  fi
}

release
bash "$script_dir/scripts/deploy.sh" "$bundle" "$new"
head_is "$new"
[[ "$(cat "$fixture/server/.env")" == private-environment ]]
[[ "$(cat "$fixture/server/.niyam-bot-state.json")" == persistent-risk-state ]]
echo 'PASS: deployment preserves environment and risk state'

git -C "$fixture/server" reset --hard -q "$old"
printf stopped > "$fixture/status"
release
reject
head_is "$old"
echo 'PASS: deliberately stopped bot stays stopped'

printf online > "$fixture/status"
touch "$fixture/fail-next-restart"
release
reject
head_is "$old"
[[ "$(cat "$fixture/status")" == online ]]
echo 'PASS: failed restart rolls code back and restarts previous release'


# A website check failure must roll the bot release back too.
git -C "$fixture/server" reset --hard -q "$old"
printf '#!/usr/bin/env bash\nexit 1\n' > "$fixture/bin/curl"
chmod +x "$fixture/bin/curl"
printf '\nWEB_HEALTH_URL=http://127.0.0.1:3000/healthz\n' >> "$fixture/config"
release
reject
head_is "$old"
[[ "$(cat "$fixture/status")" == online ]]
echo 'PASS: failed website health check restores previous release'
sed -i '/^WEB_HEALTH_URL=/d' "$fixture/config"
printf 'server edit\n' > "$fixture/server/src/main.js"
release
reject
head_is "$old"
[[ "$(cat "$fixture/server/src/main.js")" == 'server edit' ]]
echo 'PASS: tracked server edits are protected'
