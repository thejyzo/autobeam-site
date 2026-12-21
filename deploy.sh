#!/bin/sh
# Runs on the hosting via cron (every few minutes):
#  1) USD rate (hourly)  2) stock from the accounting sheet  3) pull code from GitHub
#  4) rebuild the site from the admin DB when code/stock/products changed, then sync into the web root.
set -e
# cron на хостингу запускає з урізаним PATH — php лежить у /usr/local/php82/bin
PATH="/usr/local/php82/bin:/usr/local/bin:/usr/bin:/bin:$PATH"; export PATH
REPO="$HOME/autobeam_repo"
WWW="$HOME/autobeam.com.ua/www"
DATA="$HOME/autobeam_data"
BUILD="$HOME/autobeam_build"
mkdir -p "$DATA"
cd "$REPO"
if [ -z "$(find "$WWW/rate.json" -mmin -60 2>/dev/null)" ]; then /bin/sh "$REPO/update_rate.sh" || true; fi

NEED=""
git fetch -q origin main
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ] || [ "$1" = "force" ]; then
  git reset -q --hard origin/main
  NEED="code $(git rev-parse --short HEAD)"
fi
# first run: fill the admin DB from data/products.json
[ -f "$DATA/products.sqlite" ] || php "$REPO/server/import_products.php"
[ -f "$DATA/data_keys.json" ] || cp "$REPO/data/data_keys.json" "$DATA/"
php "$REPO/server/stock.php" || true
# «Каталог» (БД остатків) → картки: номер, ціна, позиція. Вмикає власник: touch ~/autobeam_data/catalog_sync.on
[ -f "$DATA/catalog_sync.on" ] && { python3 "$REPO/tools/catalog_sync.py" --yes || true; }
php "$REPO/tools/novapay_poll.php" >> "$DATA/novapay.log" 2>&1 || { rc=$?; echo "$(date '+%F %T') novapay_poll exit $rc (php $(php -r 'echo PHP_VERSION;' 2>&1))" >> "$DATA/novapay.log"; }   # NovaPay → бот «Каса» (якщо налаштовано); будь-який вивід/падіння — у журнал
# monobank + NovaPay → ~/autobeam_data/bank_ops.json для листа «Банк: выгрузка» (о 9, 13, 17, 21 год; у фоні — monobank дозволяє 1 запит/хв)
( php "$REPO/tools/bank_fetch.php" >> "$DATA/bank.log" 2>&1 & ) || true
# разова діагностика бота «Каса» (спрацьовує раз на CHECK_ID у файлі) → звіт у Telegram
( php "$REPO/tools/mono_check.php" >> "$DATA/mono_check.log" 2>&1 & ) || true
# сторож webhook monobank (раз на годину): якщо банк зняв webhook — ставить назад і досилає пропущені надходження в бот «Каса»
( php "$REPO/tools/mono_watch.php" >> "$DATA/mono_watch.log" 2>&1 & ) || true
[ -f "$DATA/publish" ] && NEED="$NEED publish"
# rebuild when today's rate changes (prices in HTML and feeds must match what the browser shows)
RATE_NOW=$(cat "$WWW/rate.json" 2>/dev/null | sed -n 's/.*"rate":\([0-9.]*\).*/\1/p')
[ -n "$RATE_NOW" ] && [ "$RATE_NOW" != "$(cat "$DATA/built_rate" 2>/dev/null)" ] && NEED="$NEED rate"

if [ -n "$NEED" ]; then
  rm -f "$DATA/publish" "$DATA/dirty"
  if ! AB_OUT="$BUILD" AB_DB="$DATA/products.sqlite" AB_STOCK="$DATA/stock.json" AB_RATE="$WWW/rate.json" python3 "$REPO/build.py" > "$DATA/build.log" 2>&1; then
    echo "$(date '+%F %T') BUILD FAILED:$NEED | $(tail -1 "$DATA/build.log")" >> "$HOME/deploy.log"
    touch "$DATA/publish"   # retry on the next run
    # one Telegram alert per failure streak (cron retries every 15 min — don't spam)
    if [ ! -f "$DATA/build_failed" ]; then
      touch "$DATA/build_failed"
      php "$REPO/server/notify.php" "⚠️ Сайт autobeam.com.ua не зібрався ($(date '+%d.%m %H:%M')). Зараз працює попередня версія. Помилка: $(tail -1 "$DATA/build.log")" || true
    fi
    exit 1
  fi
  [ -n "$RATE_NOW" ] && echo "$RATE_NOW" > "$DATA/built_rate"
  rsync -a --delete --exclude '/.htaccess' --exclude '/.well-known' --exclude '/rate.json' --exclude '/media' "$BUILD/" "$WWW/"
  echo "$(date '+%F %T') built+deployed:$NEED | $(tail -1 "$DATA/build.log")" >> "$HOME/deploy.log"
  if [ -f "$DATA/build_failed" ]; then
    rm -f "$DATA/build_failed"
    php "$REPO/server/notify.php" "✅ Сайт autobeam.com.ua знову збирається і оновлений." || true
  fi
fi
