<?php
// AutoBeam: збереження ключів eBay і OLX на сервері (приховане введення, нічого не потрапляє в історію команд).
// Запуск:  php ~/autobeam_repo/tools/setup_api.php olx     — OLX Partner API (client_id + client_secret) і посилання для авторизації
//          php ~/autobeam_repo/tools/setup_api.php ebay    — eBay Trading API (App ID, Dev ID, Cert ID, User token) + перевірка
//          php ~/autobeam_repo/tools/setup_api.php sheets  — ключ для Google-таблиці («Входящие операции» читає покупки eBay)
//          php ~/autobeam_repo/tools/setup_api.php monitor — Telegram-бот монітора нових лотів eBay
//          php ~/autobeam_repo/tools/setup_api.php mono    — monobank ФОП → webhook → Telegram-бот «Каса» (надходження)
//          php ~/autobeam_repo/tools/setup_api.php novapay — NovaPay ФОП (Бізнес-кабінет API) → бот «Каса» (опитування, tools/novapay_poll.php)
//          php ~/autobeam_repo/tools/setup_api.php kassabot — особистий бот каси: миттєві повідомлення (вебхук → api/kb_hook.php → таблиця); «kassabot off» — назад на щохвилинну перевірку
//          php ~/autobeam_repo/tools/setup_api.php bank    — рахунки monobank для щоденної вигрузки ВСІХ операцій (tools/bank_fetch.php → лист «Банк: выгрузка»)
// Ключі зберігаються в ~/autobeam_secrets.php (права 600), поза сайтом.

if (PHP_SAPI !== 'cli') exit("Тільки з консолі\n");
$home = getenv('HOME') ?: dirname(__DIR__, 2);
$file = "$home/autobeam_secrets.php";
$cfg = is_file($file) ? (include $file) : [];
if (!is_array($cfg)) $cfg = [];

function ask($label, $hidden = true) {
  echo $label . ($hidden ? " (не відображається): " : ": ");
  if ($hidden) system('stty -echo');
  $v = trim((string) fgets(STDIN));
  if ($hidden) { system('stty echo'); echo "\n"; }
  return $v;
}
function save($file, $cfg) {
  file_put_contents($file, "<?php\nreturn " . var_export($cfg, true) . ";\n", LOCK_EX);
  chmod($file, 0600);
}

$what = $argv[1] ?? '';

if ($what === 'olx') {
  $id = ask('OLX client_id', false);
  $secret = ask('OLX client_secret');
  if (!preg_match('/^\d+$/', $id) || strlen($secret) < 10) exit("Не схоже на client_id / client_secret. Нічого не змінено.\n");
  $cfg['olx_client_id'] = $id;
  $cfg['olx_client_secret'] = $secret;
  $cfg['olx_state'] = bin2hex(random_bytes(16));
  save($file, $cfg);
  $url = 'https://www.olx.ua/oauth/authorize/?' . http_build_query([
    'client_id' => $id, 'response_type' => 'code', 'state' => $cfg['olx_state'], 'scope' => 'read write v2',
    'redirect_uri' => 'https://autobeam.com.ua/admin/olx_callback.php']);
  echo "Збережено. Тепер відкрийте в браузері (увійдіть в OLX-акаунт магазину і підтвердіть доступ):\n\n$url\n\n";
  exit;
}

if ($what === 'ebay') {
  $cfg['ebay_app_id'] = ask('eBay App ID (Client ID)', false);
  $cfg['ebay_dev_id'] = ask('eBay Dev ID', false);
  $cfg['ebay_cert_id'] = ask('eBay Cert ID (Client Secret)');
  // The token is ~800–2000 chars; when copied from the eBay page it often contains line breaks.
  // Read lines until an empty line and glue them together. Alternative: put the token into ~/ebay_token.txt and type: file
  echo "eBay User Token: вставте токен і натисніть Enter ДВІЧІ (порожній рядок = кінець).\n"
     . "Або збережіть токен у файл ~/ebay_token.txt (файловий менеджер хостингу) і введіть слово file.\n";
  system('stty -echo');
  $tok = '';
  while (($line = fgets(STDIN)) !== false) {
    $line = trim($line);
    if ($line === '' && $tok !== '') break;
    if ($line === 'file' && $tok === '') {
      $f = "$GLOBALS[home]/ebay_token.txt";
      $tok = is_file($f) ? (string) file_get_contents($f) : '';
      if (is_file($f)) { @unlink($f); }
      break;
    }
    $tok .= $line;
  }
  system('stty echo');
  $tok = preg_replace('/\s+/', '', $tok);
  echo "Отримано символів: " . strlen($tok) . "\n";
  $cfg['ebay_token'] = $tok;
  // Two valid formats: new compact Auth'n'Auth "v^1.1#i^1#...#t^..." (~100 chars, ends with "=" or "==") and legacy "AgAAAA**..." (~800+).
  $ok = (strpos($tok, 'v^1.1#') === 0 && strpos($tok, '#t^') !== false && strlen($tok) >= 60) || (strpos($tok, 'AgAAAA') === 0 && strlen($tok) >= 300);
  if (!$ok) exit("Не схоже на токен eBay (має починатися з v^1.1# або AgAAAA). Нічого не змінено.\n");
  save($file, $cfg);
  $xml = '<?xml version="1.0" encoding="utf-8"?><GetUserRequest xmlns="urn:ebay:apis:eBLBaseComponents">'
       . '<RequesterCredentials><eBayAuthToken>' . htmlspecialchars($cfg['ebay_token']) . '</eBayAuthToken></RequesterCredentials></GetUserRequest>';
  $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 30, 'ignore_errors' => true, 'content' => $xml,
    'header' => "Content-Type: text/xml\r\nX-EBAY-API-COMPATIBILITY-LEVEL: 1193\r\nX-EBAY-API-CALL-NAME: GetUser\r\nX-EBAY-API-SITEID: 0\r\n"
              . "X-EBAY-API-APP-NAME: {$cfg['ebay_app_id']}\r\nX-EBAY-API-DEV-NAME: {$cfg['ebay_dev_id']}\r\nX-EBAY-API-CERT-NAME: {$cfg['ebay_cert_id']}\r\n"]]);
  $r = @file_get_contents('https://api.ebay.com/ws/api.dll', false, $ctx);
  if ($r && preg_match('#<Ack>(Success|Warning)</Ack>#', $r) && preg_match('#<UserID>([^<]+)</UserID>#', $r, $m)) {
    echo "Збережено. eBay відповів: акаунт {$m[1]}. Підключення працює.\n";
  } else {
    preg_match('#<LongMessage>([^<]+)</LongMessage>#', (string) $r, $e);
    echo "Ключі збережено, але eBay не прийняв запит: " . ($e[1] ?? 'немає відповіді') . "\nНапишіть мені цей текст (без ключів).\n";
  }
  exit;
}

if ($what === 'sheets') {
  // Key for the Google Sheet script to read eBay purchases from https://autobeam.com.ua/admin/ebay_feed.php
  if (empty($cfg['sheets_key']) || in_array('new', $argv, true)) { $cfg['sheets_key'] = bin2hex(random_bytes(24)); save($file, $cfg); }
  echo "Ключ для таблиці (скопіюйте у Apps Script → Налаштування проєкту → Властивості скрипта, назва EBAY_FEED_KEY):\n\n"
     . $cfg['sheets_key'] . "\n\nНовий ключ (старий перестане працювати): php ~/autobeam_repo/tools/setup_api.php sheets new\n";
  exit;
}

if ($what === 'monitor') {
  // Telegram-бот монітора eBay (@autobeam_monitor_bot): токен від @BotFather + чат, куди слати
  $tok = ask('Токен бота монітора від @BotFather');
  if (!preg_match('/^\d+:[A-Za-z0-9_-]{30,}$/', $tok)) exit("Не схоже на токен бота. Нічого не змінено.\n");
  $me = json_decode((string) @file_get_contents("https://api.telegram.org/bot$tok/getMe"), true);
  if (empty($me['ok'])) exit("Telegram не прийняв токен. Нічого не змінено.\n");
  echo "Бот @{$me['result']['username']} знайдено.\nВідкрийте його в Telegram, натисніть «Start» (або напишіть будь-що), потім поверніться сюди і натисніть Enter.";
  fgets(STDIN);
  $up = json_decode((string) @file_get_contents("https://api.telegram.org/bot$tok/getUpdates"), true);
  $chat = null;
  foreach (array_reverse($up['result'] ?? []) as $u) { $c = $u['message']['chat']['id'] ?? ($u['my_chat_member']['chat']['id'] ?? null); if ($c) { $chat = $c; break; } }
  if (!$chat) exit("Не бачу повідомлення боту. Натисніть Start у боті і запустіть команду ще раз.\n");
  $cfg['tg_mon_token'] = $tok; $cfg['tg_mon_chat'] = $chat;
  save($file, $cfg);
  require __DIR__ . '/ebay_lib.php';
  tg_send($tok, $chat, '✅ AutoBeam монітор eBay підключено. Сюди приходитимуть нові лоти за аркушем «Запити».');
  echo "Збережено. У бот надіслано тестове повідомлення.\n";
  exit;
}

if ($what === 'mono') {
  // monobank (особистий API, лише читання) → webhook src/api/mono.php → Telegram-бот «Каса».
  // Повторний запуск: можна лишити старий токен/бот (Enter) і лише перевстановити webhook.
  $mono = function ($method, $path, $tok, $body = null) {
    $ctx = stream_context_create(['http' => ['method' => $method, 'timeout' => 20, 'ignore_errors' => true,
      'header' => "X-Token: $tok\r\nContent-Type: application/json\r\n", 'content' => $body === null ? '' : json_encode($body)]]);
    $r = @file_get_contents("https://api.monobank.ua$path", false, $ctx);
    preg_match('#^HTTP/\S+ (\d+)#', $http_response_header[0] ?? '', $m);
    return [(int) ($m[1] ?? 0), json_decode((string) $r, true), (string) $r];
  };
  $tok = ask('Токен monobank (api.monobank.ua; Enter = залишити збережений)');
  if ($tok === '') $tok = $cfg['mono_token'] ?? '';
  if (strlen($tok) < 30) exit("Не схоже на токен monobank. Нічого не змінено.\n");
  [$code, $info, $raw] = $mono('GET', '/personal/client-info', $tok);
  if ($code !== 200 || empty($info['accounts'])) exit("monobank не прийняв токен (HTTP $code): " . substr($raw, 0, 200) . "\nЯкщо «Too many requests» — зачекайте хвилину. Нічого не змінено.\n");
  echo "Власник: {$info['name']}\nРахунки:\n";
  $fop = [];
  foreach ($info['accounts'] as $a) {
    $cur = [980 => 'UAH', 840 => 'USD', 978 => 'EUR'][$a['currencyCode']] ?? $a['currencyCode'];
    $tail = !empty($a['iban']) ? '…' . substr($a['iban'], -7) : '';
    $pan = !empty($a['maskedPan'][0]) ? $a['maskedPan'][0] : '';
    echo "  - {$a['type']} $cur $tail $pan\n";
    if ($a['type'] === 'fop' && (int) $a['currencyCode'] === 980) $fop[$a['id']] = 'ФОП Monobank · А';
  }
  if (!$fop) exit("Гривневого рахунку ФОП серед рахунків немає. Нічого не змінено.\n");
  if (count($fop) > 1) { $i = 1; foreach ($fop as $id => $l) $fop[$id] = "$l #" . $i++; }
  echo "Сповіщення будуть для: " . implode(', ', $fop) . "\n";

  $bt = ask('Токен бота «Каса» від @BotFather (Enter = залишити збережений)');
  if ($bt === '') $bt = $cfg['tg_kasa_token'] ?? '';
  if (!preg_match('/^\d+:[A-Za-z0-9_-]{30,}$/', $bt)) exit("Не схоже на токен бота. Нічого не змінено.\n");
  $me = json_decode((string) @file_get_contents("https://api.telegram.org/bot$bt/getMe"), true);
  if (empty($me['ok'])) exit("Telegram не прийняв токен бота. Нічого не змінено.\n");
  $chat = ($bt === ($cfg['tg_kasa_token'] ?? '')) ? ($cfg['tg_kasa_chat'] ?? null) : null;
  if (!$chat) {
    echo "Бот @{$me['result']['username']} знайдено.\nВідкрийте його в Telegram, натисніть «Start», потім поверніться сюди і натисніть Enter.";
    fgets(STDIN);
    $up = json_decode((string) @file_get_contents("https://api.telegram.org/bot$bt/getUpdates"), true);
    foreach (array_reverse($up['result'] ?? []) as $u) { $c = $u['message']['chat']['id'] ?? ($u['my_chat_member']['chat']['id'] ?? null); if ($c) { $chat = $c; break; } }
    if (!$chat) exit("Не бачу повідомлення боту. Натисніть Start у боті і запустіть команду ще раз.\n");
  }

  $cfg['mono_token'] = $tok;
  $cfg['mono_accounts'] = $fop;
  $cfg['tg_kasa_token'] = $bt;
  $cfg['tg_kasa_chat'] = $chat;
  if (empty($cfg['mono_hook_key'])) $cfg['mono_hook_key'] = bin2hex(random_bytes(16));
  save($file, $cfg);

  $url = 'https://autobeam.com.ua/api/mono.php?k=' . $cfg['mono_hook_key'];
  $check = @file_get_contents($url);
  if (trim((string) $check) !== 'ok') exit("Збережено, але адреса webhook ще не відповідає (сайт не оновився?). Запустіть ./deploy.sh force і повторіть команду (Enter, Enter).\n");
  [$code, , $raw] = $mono('POST', '/personal/webhook', $tok, ['webHookUrl' => $url]);
  if ($code !== 200) exit("Збережено, але monobank не встановив webhook (HTTP $code): " . substr($raw, 0, 200) . "\nЗачекайте хвилину і повторіть команду (Enter, Enter).\n");
  require __DIR__ . '/ebay_lib.php';
  tg_send($bt, $chat, "✅ AutoBeam Каса підключено.\nСюди приходитимуть надходження на: " . implode(', ', $fop) . '.');
  echo "Готово: webhook встановлено, у бот надіслано тестове повідомлення.\n";
  exit;
}

if ($what === 'novapay') {
  // NovaPay Бізнес-кабінет API (лише читання) → tools/novapay_poll.php → той самий бот «Каса».
  // Refresh Token і сертифікат генеруються в Бізнес-хабі: Система → Налаштування → API → Генерація Refresh Token.
  if (empty($cfg['tg_kasa_token']) || empty($cfg['tg_kasa_chat'])) exit("Спершу підключіть бот «Каса»: php ~/autobeam_repo/tools/setup_api.php mono\n");
  require __DIR__ . '/novapay_lib.php';
  $login = ask('Логін Бізнес-кабінету NovaPay (Enter = залишити збережений)', false);
  if ($login === '') $login = $cfg['novapay_login'] ?? '';
  if ($login === '') exit("Потрібен логін. Нічого не змінено.\n");
  $rt = ask('Refresh Token з Бізнес-хабу');
  if (strlen($rt) < 16) exit("Не схоже на Refresh Token. Нічого не змінено.\n");
  echo "Вставте сертифікат (від -----BEGIN до -----END … KEY-----) і натисніть Enter:\n";
  $cert = '';
  while (($line = fgets(STDIN)) !== false) {
    $line = rtrim($line, "\r\n");
    if (trim($line) === '' && $cert === '') continue;
    $cert .= $line . "\n";
    if (strpos($line, '-----END') !== false) break;
  }
  $cert = trim($cert);
  if (strpos($cert, '-----BEGIN') === false || strpos($cert, '-----END') === false) exit("Не схоже на сертифікат. Нічого не змінено.\n");

  $st = np_state_load();
  $st['refresh_token'] = $rt; $st['public_certificate'] = $cert; unset($st['jwt'], $st['jwt_until']);
  np_state_save($st);
  try {
    $jwt = np_jwt($login, true);
    $clients = np_call('GetClientsList', ['jwt' => $jwt]);
    $accs = [];
    foreach ($clients->clients->Clients as $c) {
      echo "Підприємство: {$c->name}\n";
      $al = np_call('GetAccountsList', ['jwt' => $jwt, 'client_id' => (string) $c->id]);
      foreach ($al->accounts->Accounts as $a) {
        echo "  - {$a->currency} …" . substr((string) $a->IBAN, -7) . " {$a->statuscode}\n";
        if ((string) $a->currency === 'UAH' && (int) $a->status === 1) $accs[(string) $a->id] = ['iban' => (string) $a->IBAN, 'label' => 'ФОП NovaPay · А'];
      }
    }
  } catch (Exception $x) {
    exit("NovaPay не прийняв дані: " . $x->getMessage() . "\nЯкщо токен уже використано — згенеруйте новий у Бізнес-хабі і повторіть.\n");
  }
  if (!$accs) exit("Активного гривневого рахунку не знайдено. Перевірте, що при генерації токена вибрано ФОП.\n");
  if (count($accs) > 1) { $i = 1; foreach ($accs as $id => $a) $accs[$id]['label'] .= ' #' . $i++; }
  $cfg['novapay_login'] = $login;
  $cfg['novapay_accounts'] = $accs;
  save($file, $cfg);
  echo "Позначаю вже наявні платежі як бачені (щоб бот не надіслав старі)...\n";
  passthru('php ' . escapeshellarg(__DIR__ . '/novapay_poll.php') . ' --init', $rc);
  if ($rc !== 0) exit("Збережено, але перший запит виписки не вдався — напишіть мені текст помилки.\n");
  require_once __DIR__ . '/ebay_lib.php';
  tg_send($cfg['tg_kasa_token'], $cfg['tg_kasa_chat'], "✅ NovaPay підключено.\nСюди приходитимуть надходження на: " . implode(', ', array_column($accs, 'label')) . ' (перевірка кожні 5–15 хв).');
  echo "Готово: NovaPay підключено, у бот надіслано тестове повідомлення.\n";
  exit;
}

if ($what === 'bank') {
  // monobank (особистий API, лише читання) → tools/bank_fetch.php: щоденна вигрузка ВСІХ операцій (і витрат) для «Кассы».
  // Можна кілька токенів: запустіть команду для кожної людини (Анастасія — ФОП + чорна картка; Сергій — біла картка).
  // Назви рахунків мають збігатися з колонкою «Счет» у «Кассе».
  $mono = function ($path, $tok) {
    $ctx = stream_context_create(['http' => ['method' => 'GET', 'timeout' => 20, 'ignore_errors' => true, 'header' => "X-Token: $tok\r\n"]]);
    $r = @file_get_contents("https://api.monobank.ua$path", false, $ctx);
    preg_match('#^HTTP/\S+ (\d+)#', $http_response_header[0] ?? '', $m);
    return [(int) ($m[1] ?? 0), json_decode((string) $r, true), (string) $r];
  };
  $hint = (empty($cfg['bank_mono']) && !empty($cfg['mono_token'])) ? '; Enter = токен, збережений для бота «Каса»' : '';
  $tok = ask("Токен monobank людини, чиї рахунки додаємо (api.monobank.ua$hint)");
  if ($tok === '' && $hint) $tok = $cfg['mono_token'];
  if (strlen($tok) < 30) exit("Не схоже на токен monobank. Нічого не змінено.\n");
  [$code, $info, $raw] = $mono('/personal/client-info', $tok);
  if ($code !== 200 || empty($info['accounts'])) exit("monobank не прийняв токен (HTTP $code): " . substr($raw, 0, 200) . "\nЯкщо «Too many requests» — зачекайте хвилину. Нічого не змінено.\n");
  echo "Власник: {$info['name']}\n";
  echo "Для кожного рахунку введіть назву рахунку з «Кассы» (напр. «Monobank UAH · А», «ФОП Monobank · А», «Monobank UAH», «Monobank USD»)\n"
     . "або Enter — не вивантажувати цей рахунок.\n";
  $curs = [980 => 'UAH', 840 => 'USD', 978 => 'EUR'];
  $accounts = []; $currency = [];
  foreach ($info['accounts'] as $a) {
    $c = $curs[$a['currencyCode']] ?? $a['currencyCode'];
    $tail = !empty($a['iban']) ? '…' . substr($a['iban'], -7) : '';
    $pan = !empty($a['maskedPan'][0]) ? $a['maskedPan'][0] : '';
    $bal = number_format(($a['balance'] ?? 0) / 100, 2, ',', ' ');
    $label = ask("  {$a['type']} $c $pan $tail (залишок $bal)", false);
    if ($label !== '') { $accounts[$a['id']] = $label; $currency[$a['id']] = (int) $a['currencyCode']; }
  }
  if (!$accounts) exit("Жодного рахунку не вибрано. Нічого не змінено.\n");
  $list = $cfg['bank_mono'] ?? [];
  $list = array_values(array_filter($list, function ($t) use ($info) { return ($t['client'] ?? '') !== ($info['clientId'] ?? ''); }));
  $list[] = ['client' => $info['clientId'] ?? '', 'name' => $info['name'] ?? '', 'token' => $tok, 'accounts' => $accounts, 'currency' => $currency];
  $cfg['bank_mono'] = $list;
  save($file, $cfg);
  echo "Збережено: " . implode(', ', $accounts) . ".\nУсього людей: " . count($list) . ". Перша вигрузка (кілька хвилин — monobank дозволяє 1 запит на хвилину):\n"
     . "  php ~/autobeam_repo/tools/bank_fetch.php --force --days=7\n";
  exit;
}

if ($what === 'kassabot') {
  $tg = function ($tok, $method, $params = []) {
    $r = @file_get_contents("https://api.telegram.org/bot$tok/$method", false, stream_context_create(['http' => [
      'method' => 'POST', 'header' => 'Content-Type: application/x-www-form-urlencoded', 'timeout' => 20, 'ignore_errors' => true,
      'content' => http_build_query($params)]]));
    return json_decode((string) $r, true) ?: [];
  };
  if (($argv[2] ?? '') === 'off') {
    if (empty($cfg['kb_bot_token'])) exit("Бот каси ще не налаштовано.\n");
    $r = $tg($cfg['kb_bot_token'], 'deleteWebhook');
    exit(!empty($r['ok']) ? "Вебхук знято — бот знову перевіряє повідомлення щохвилини (kbPoll).\n" : "Помилка Telegram: " . ($r['description'] ?? '?') . "\n");
  }
  $tok = ask('Токен особистого бота каси (той самий, що KB_BOT_TOKEN; Enter — залишити збережений)');
  if ($tok === '') $tok = (string) ($cfg['kb_bot_token'] ?? '');
  $me = $tok !== '' ? $tg($tok, 'getMe') : [];
  if (empty($me['ok'])) exit("Telegram не прийняв токен. Нічого не змінено.\n");
  $url = ask('URL веб-застосунку таблиці (…/exec; Enter — залишити збережений)', false);
  if ($url === '') $url = (string) ($cfg['kb_gas_url'] ?? '');
  if (!preg_match('~^https://script\.google\.com/macros/s/[\w-]+/exec$~', $url)) exit("Потрібна адреса виду https://script.google.com/macros/s/…/exec. Нічого не змінено.\n");
  $cfg['kb_bot_token'] = $tok;
  $cfg['kb_gas_url'] = $url;
  if (empty($cfg['kb_hook_key']) || in_array('new', $argv, true)) $cfg['kb_hook_key'] = bin2hex(random_bytes(24));
  save($file, $cfg);
  $r = $tg($tok, 'setWebhook', ['url' => 'https://autobeam.com.ua/api/kb_hook.php', 'secret_token' => $cfg['kb_hook_key'],
    'allowed_updates' => json_encode(['message']), 'max_connections' => 1]);
  if (empty($r['ok'])) exit("Збережено, але вебхук не встановився: " . ($r['description'] ?? '?') . "\n");
  echo "Готово: @{$me['result']['username']} → autobeam.com.ua → таблиця.\n"
     . "Тепер у таблиці: Apps Script → Налаштування проєкту → Властивості скрипта → KB_HOOK_KEY =\n  {$cfg['kb_hook_key']}\n"
     . "(до цього бот відповідатиме «Не дійшло до таблиці»). Повернутися до перевірки щохвилини: php ~/autobeam_repo/tools/setup_api.php kassabot off\n";
  exit;
}

echo "Вкажіть: olx, ebay, sheets, monitor, mono, novapay, bank або kassabot\n";
