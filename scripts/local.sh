#!/bin/bash
# Runs the whole local setup of the widget, the back offices and the WooCommerce shop. See docs/local-setup.md.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
widget="$root/packages/widget"
logs="$widget/.local/logs"
panelPort=4400
servicePort=8795
consolePort=5190
guidePort=4500
shopPort=8480
newShopPort=8490
practicePort=8470
prestaShopPort=8460

usage() {
  cat <<TEXT
Usage: pnpm local <command>

  up        Install, build, and start everything. Run it again after a change: it restarts the stack and keeps the data.
              --env-file <path>  The env file. Without it: DEMO_ENV_FILE, then .env here, then .env of the main checkout
              --new-shop         Also start a second shop, which was never connected, on port $newShopPort
              --practice         Also start a WordPress without a shop, a practice that takes appointments, on port $practicePort
              --prestashop       Also start a PrestaShop, on port $prestaShopPort
              --scripted         Answer with a fixed model in a separate database, without wisp-proxy and without the shop
  status    Say which addresses answer. Fails when one does not
  down      Stop everything except PostgreSQL, which other checkouts share. The data stays
TEXT
}

fail() {
  echo "local: $1" >&2
  exit 1
}

listener() {
  lsof -nP -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null | head -1 || true
}

folderOf() {
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'
}

# Stops what this checkout runs on a port, and refuses to touch what anything else runs there.
free() {
  local pid
  pid="$(listener "$1")"
  if [ -z "$pid" ]; then
    return
  fi
  case "$(folderOf "$pid")/" in
    "$root"/*) kill "$pid" 2>/dev/null || true ;;
    *) fail "port $1 belongs to process $pid, started in $(folderOf "$pid"). Stop it there first." ;;
  esac
  for _ in $(seq 1 50); do
    if [ -z "$(listener "$1")" ]; then
      return
    fi
    sleep 0.2
  done
  fail "process $pid does not leave port $1."
}

stopStack() {
  free "$panelPort"
  free "$servicePort"
  free "$consolePort"
  free "$guidePort"
}

findEnvFile() {
  local main candidate
  main="$(cd "$root" && cd "$(git rev-parse --git-common-dir 2>/dev/null || echo .git)/.." 2>/dev/null && pwd || true)"
  for candidate in "$envFile" "${DEMO_ENV_FILE:-}" "$root/.env" "$main/.env"; do
    if [ -n "$candidate" ] && [ -f "$candidate" ]; then
      envFile="$(cd "$(dirname "$candidate")" && pwd)/$(basename "$candidate")"
      return
    fi
    if [ -n "$candidate" ] && [ "$candidate" = "$envFile" ]; then
      fail "$envFile does not exist."
    fi
  done
  fail "no env file. Pass --env-file <path>. docs/local-setup.md lists the names it needs."
}

checkEnvFile() {
  local name missing=""
  local names="MEMBER_JWT_ISSUER MEMBER_JWKS_URL MEMBER_JWT_AUDIENCE CONSOLE_ORIGINS VITE_CLERK_PUBLISHABLE_KEY CLERK_LINKED_ORG"
  if [ -z "$scripted" ]; then
    names="$names PROXY_URL PROXY_SERVICE_CREDENTIAL"
  fi
  for name in $names; do
    if ! grep -Eq "^(export )?$name=.+" "$envFile"; then
      missing="$missing $name"
    fi
  done
  if [ -n "$missing" ]; then
    fail "$envFile lacks:$missing"
  fi
}

checkTools() {
  local tool
  for tool in node pnpm docker lsof curl; do
    command -v "$tool" >/dev/null || fail "$tool is not installed."
  done
  if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
    fail "Node 22 or later is needed. This is $(node --version)."
  fi
  docker info >/dev/null 2>&1 || fail "Docker does not run."
}

# Runs one step quietly, and shows its log only when it fails.
step() {
  local title="$1" log="$logs/$2.log"
  shift 2
  echo "• $title"
  if ! "$@" >"$log" 2>&1; then
    tail -20 "$log" >&2
    fail "this step failed. Its whole log is $log"
  fi
}

startStack() {
  local options=(--env-file "$envFile")
  if [ -n "$scripted" ]; then
    options+=(--scripted)
  fi
  echo "• Start the service, the panel, the sites and the Console"
  cd "$widget"
  nohup npx tsx --require ../service/tests/helpers/zstdShim.cjs scripts/localStack.ts "${options[@]}" >"$logs/stack.log" 2>&1 </dev/null &
  local stack=$!
  until grep -q "^Ready" "$logs/stack.log"; do
    if ! kill -0 "$stack" 2>/dev/null; then
      tail -20 "$logs/stack.log" >&2
      fail "the stack did not start. Its whole log is $logs/stack.log"
    fi
    sleep 0.5
  done
  nohup npx tsx scripts/guide.ts >"$logs/guide.log" 2>&1 </dev/null &
  for _ in $(seq 1 60); do
    if curl -s -o /dev/null -m 2 "http://localhost:$consolePort/" && curl -s -o /dev/null -m 2 "http://localhost:$guidePort/"; then
      return
    fi
    sleep 0.5
  done
}

newShop() {
  COMPOSE_PROJECT_NAME=wisp-embed-new-shop WISP_SHOP_PORT=$newShopPort WISP_MAILBOX_PORT=8031 "$@"
}

practice() {
  COMPOSE_PROJECT_NAME=wisp-embed-practice WISP_SITE=practice WISP_SHOP_PORT=$practicePort WISP_MAILBOX_PORT=8037 "$@"
}

isStarted() {
  [ -n "$(docker ps -q --filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.service=${2:-wordpress}")" ]
}

# A shop mounts the extension of one checkout, so a second checkout must not take it while it runs.
checkShop() {
  local folder
  folder="$(docker ps --filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.service=${2:-wordpress}" --format '{{.Label "com.docker.compose.project.working_dir"}}')"
  case "${folder:-$root}/" in
    "$root"/*) ;;
    *) fail "the shop $1 runs from $folder. Run pnpm local down there first." ;;
  esac
}

up() {
  checkTools
  findEnvFile
  checkEnvFile
  if [ -z "$scripted" ]; then
    checkShop wisp-embed-wordpress
  fi
  if [ -n "$withNewShop" ]; then
    checkShop wisp-embed-new-shop
  fi
  if [ -n "$withPractice" ]; then
    checkShop wisp-embed-practice
  fi
  if [ -n "$withPrestaShop" ]; then
    checkShop wisp-embed-prestashop shop
  fi
  mkdir -p "$logs"
  cd "$root"
  stopStack
  step "Install the packages" install pnpm install --frozen-lockfile
  step "Start PostgreSQL" postgres docker compose up -d --wait postgres
  step "Fetch the retrieval model" model pnpm --filter @wisp-embed/service fetch-model
  step "Build the WordPress extension and the PrestaShop module" extension pnpm --filter @wisp-embed/connector exec tsx scripts/build.ts local
  if [ -z "$scripted" ]; then
    step "Start the WooCommerce shop" shop packages/connector/wordpress/setup.sh
  fi
  if [ -n "$withNewShop" ]; then
    step "Start the shop that was never connected" newShop newShop packages/connector/wordpress/setup.sh
  fi
  if [ -n "$withPractice" ]; then
    step "Start the WordPress without a shop" practice practice packages/connector/wordpress/setup.sh
  fi
  if [ -n "$withPrestaShop" ]; then
    step "Start the PrestaShop" prestashop packages/connector/prestashop/setup.sh
  fi
  startStack
  echo
  status
}

answers() {
  local code
  code="$(curl -s -o /dev/null -m 8 -w '%{http_code}' "$2" || true)"
  if [ "$code" = 000 ] || [ "$code" -ge 500 ]; then
    printf '  DOWN  %-26s %s\n' "$1" "$2"
    down=yes
    return
  fi
  printf '  ok    %-26s %s\n' "$1" "$2"
}

status() {
  local down=""
  answers "Guide (French)" "http://localhost:$guidePort"
  answers "Console" "http://localhost:$consolePort/install"
  answers "Service" "http://127.0.0.1:$servicePort/v1/self-service"
  answers "Panel" "http://localhost:$panelPort/embed/v1/release.json"
  answers "F/8 Supply, camera shop" "http://localhost:4511"
  answers "bob studio, hair salon" "http://localhost:4512"
  answers "Lea & Theo, wedding" "http://localhost:4513"
  answers "orbit, software" "http://localhost:4514"
  answers "Linden Vet Clinic" "http://localhost:4515"
  answers "Ferrand Adeyemi, law firm" "http://localhost:4516"
  if isStarted wisp-embed-wordpress; then
    answers "WooCommerce shop" "http://localhost:$shopPort/wp-admin/admin.php?page=wisp-embed"
    answers "Mailbox of the shop" "http://localhost:8025"
  fi
  if isStarted wisp-embed-new-shop; then
    answers "Shop never connected" "http://localhost:$newShopPort/wp-admin/admin.php?page=wisp-embed"
  fi
  if isStarted wisp-embed-practice; then
    answers "WordPress without a shop" "http://localhost:$practicePort/wp-admin/admin.php?page=wisp-embed"
  fi
  if isStarted wisp-embed-prestashop shop; then
    answers "PrestaShop" "http://localhost:$prestaShopPort/admin-local/"
  fi
  if [ -n "$down" ]; then
    fail "something does not answer. Read $logs/stack.log, then run: pnpm local up"
  fi
}

down() {
  local file="$root/packages/connector/wordpress/compose.yaml"
  stopStack
  if isStarted wisp-embed-wordpress; then
    docker compose -f "$file" stop
  fi
  if isStarted wisp-embed-new-shop; then
    newShop docker compose -f "$file" stop
  fi
  if isStarted wisp-embed-practice; then
    practice docker compose -f "$file" stop
  fi
  if isStarted wisp-embed-prestashop shop; then
    docker compose -f "$root/packages/connector/prestashop/compose.yaml" stop
  fi
  echo "Stopped. The data stays, and PostgreSQL still runs."
}

command="${1:-help}"
shift || true
envFile=""
scripted=""
withNewShop=""
withPractice=""
withPrestaShop=""
while [ $# -gt 0 ]; do
  case "$1" in
    --env-file)
      [ $# -ge 2 ] || fail "--env-file needs a path."
      envFile="$2"
      shift
      ;;
    --scripted) scripted=yes ;;
    --new-shop) withNewShop=yes ;;
    --practice) withPractice=yes ;;
    --prestashop) withPrestaShop=yes ;;
    *) fail "unknown option $1. See: pnpm local help" ;;
  esac
  shift
done

case "$command" in
  up | status | down) "$command" ;;
  help | --help | -h) usage ;;
  *) usage && fail "unknown command $command" ;;
esac
