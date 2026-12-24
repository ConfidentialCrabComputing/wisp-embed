#!/bin/sh
# Starts a fresh WooCommerce shop with this extension on http://localhost:8480. Run it again at any time.
# WISP_SHOP_PORT, WISP_MAILBOX_PORT and COMPOSE_PROJECT_NAME start a second one beside it.
set -e
cd "$(dirname "$0")"
docker compose up -d --wait database mailbox wordpress
wp() { docker compose run --rm -T cli php -d memory_limit=512M /usr/local/bin/wp "$@"; }
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  wp core version >/dev/null 2>&1 && break
  sleep 1
done
wp core is-installed 2>/dev/null || wp core install --url="http://localhost:${WISP_SHOP_PORT:-8480}" --title="North Street Cameras" --admin_user=owner --admin_password=owner --admin_email=owner@shop.example --skip-email
if ! wp plugin is-installed woocommerce; then
  wp plugin install woocommerce --activate
  # Its welcome redirect would end the next command without an error.
  wp transient delete _wc_activation_redirect
fi
wp plugin activate woocommerce wisp-embed
wp eval-file /example/example.php
