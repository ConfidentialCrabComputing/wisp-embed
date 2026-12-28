#!/bin/sh
# Starts a PrestaShop with this module on http://localhost:8460. Run it again at any time.
# WISP_SHOP_PORT, WISP_MAILBOX_PORT and COMPOSE_PROJECT_NAME start a second one beside it.
set -e
cd "$(dirname "$0")"
address="http://localhost:${WISP_SHOP_PORT:-8460}/"
docker compose up -d --wait database mailbox
docker compose up -d shop
for attempt in $(seq 1 120); do
  # The first start installs the shop, then stops once.
  docker compose ps --status running --services | grep -q '^shop$' || docker compose start shop
  [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$address")" = 200 ] && break
  sleep 2
done
in_shop() { docker compose exec -T -u www-data shop "$@"; }
# PrestaShop draws a name for the folder of its back office. A known one is easier on this machine.
in_shop sh -c '[ -d admin-local ] || { mv "$(ls -d admin?* | grep -v "^admin-api$" | head -1)" admin-local && rm -rf var/cache/*; }'
in_shop php -d memory_limit=1G bin/console prestashop:module install wispembed
in_shop php -d memory_limit=1G /example/example.php
echo "Back office: ${address}admin-local/ (owner@shop.example, owner-local-1)"
