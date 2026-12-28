#!/bin/sh
# Starts a fresh WooCommerce shop with this extension on http://localhost:8480. Run it again at any time.
# WISP_SHOP_PORT, WISP_MAILBOX_PORT and COMPOSE_PROJECT_NAME start a second one beside it.
# WISP_SITE=practice starts a WordPress without a shop instead: a practice that takes appointments.
set -e
cd "$(dirname "$0")"
title="North Street Cameras"
if [ "${WISP_SITE:-shop}" = practice ]; then
  title="Rivage"
fi
docker compose up -d --wait database mailbox wordpress
wp() { docker compose run --rm -T cli php -d memory_limit=512M /usr/local/bin/wp "$@"; }
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  wp core version >/dev/null 2>&1 && break
  sleep 1
done
wp core is-installed 2>/dev/null || wp core install --url="http://localhost:${WISP_SHOP_PORT:-8480}" --title="$title" --admin_user=owner --admin_password=owner --admin_email=owner@shop.example --skip-email
if [ "${WISP_SITE:-shop}" = practice ]; then
  wp plugin is-installed ameliabooking || wp plugin install ameliabooking --activate
  # Its welcome redirect ends the next command without an error.
  for attempt in 1 2 3; do
    wp plugin activate wisp-embed
    [ "$(wp plugin list --name=wisp-embed --field=status)" = active ] && break
  done
  wp option update timezone_string Europe/Paris
  wp eval-file /example/exampleSite.php
  exit
fi
if ! wp plugin is-installed woocommerce; then
  wp plugin install woocommerce --activate
  # Its welcome redirect would end the next command without an error.
  wp transient delete _wc_activation_redirect
fi
wp plugin activate woocommerce wisp-embed
wp eval-file /example/example.php
