<?php
// AutoBeam: разова діагностика бота «Каса» (monobank webhook → Telegram).
// Запускається з deploy.sh; спрацьовує один раз на кожне нове значення CHECK_ID.
// Звіт іде в чат «Каса»; якщо бот «Каса» не приймає повідомлення — у службовий чат (заявки з сайту).
// Лише ЧИТАННЯ з monobank: client-info (адреса webhook, рахунки). Нічого не змінює.
//   php ~/autobeam_repo/tools/mono_check.php --force   — запустити зараз ще раз

const CHECK_ID = '2026-12-21a';
if (PHP_SAPI !== 'cli') exit;
date_default_timezone_set('Europe/Kyiv');
$home = getenv('HOME') ?: dirname(__DIR__, 2);
$data = "$home/autobeam_data";
$doneF = "$data/mono_check_done";
if (!in_array('--force', $argv, true) && trim((string) @file_get_contents($doneF)) === CHECK_ID) exit(0);
@file_put_contents($doneF, CHECK_ID);
$cfg = @include "$home/autobeam_secrets.php";
if (!is_array($cfg)) $cfg = [];

$L = ['🩺 <b>Перевірка бота «Каса»</b> · ' . date('d.m H:i')];
$e = function ($s) { return htmlspecialchars((string) $s, ENT_QUOTES); };
$mask = function ($id) { $id = (string) $id; return strlen($id) > 6 ? '…' . substr($id, -6) : $id; };

// 1. налаштування
$accs = $cfg['mono_accounts'] ?? [];
$L[] = 'Налаштування: токен ' . (empty($cfg['mono_token']) ? '❌ немає' : '✅') . ', ключ адреси ' . (empty($cfg['mono_hook_key']) ? '❌' : '✅')
  . ', бот ' . ((empty($cfg['tg_kasa_token']) || empty($cfg['tg_kasa_chat'])) ? '❌ немає' : '✅') . ', рахунків ФОП: ' . count($accs);
foreach ($accs as $id => $name) $L[] = '  · ' . $e($name) . ' ' . $mask($id);

// 1b. який саме бот стоїть у налаштуваннях (має бути @autobeam_kasa_bot)
if (!empty($cfg['tg_kasa_token'])) {
  $me = json_decode((string) @file_get_contents("https://api.telegram.org/bot{$cfg['tg_kasa_token']}/getMe", false, stream_context_create(['http' => ['timeout' => 10, 'ignore_errors' => true]])), true);
  $u = $me['result']['username'] ?? '';
  $L[] = 'Бот у налаштуваннях: ' . ($u === '' ? '❌ Telegram не прийняв токен' : '@' . $e($u) . (strcasecmp($u, 'autobeam_kasa_bot') === 0 ? ' ✅' : ' ⚠️ це НЕ @autobeam_kasa_bot'));
}

// 2. monobank: чи стоїть webhook і чи збігаються рахунки
if (!empty($cfg['mono_token'])) {
  $info = null; $code = 0;
  for ($try = 0; $try < 3; $try++) {
    $ctx = stream_context_create(['http' => ['method' => 'GET', 'timeout' => 15, 'ignore_errors' => true, 'header' => "X-Token: {$cfg['mono_token']}\r\n"]]);
    $raw = @file_get_contents('https://api.monobank.ua/personal/client-info', false, $ctx);
    $code = isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', $http_response_header[0], $m) ? (int) $m[1] : 0;
    if ($code === 200) { $info = json_decode((string) $raw, true); break; }
    sleep(62); // monobank: 1 запит на хвилину
  }
  if (!$info) {
    $L[] = "monobank: ❌ client-info не відповів (HTTP $code)";
  } else {
    $want = 'https://autobeam.com.ua/api/mono.php?k=' . ($cfg['mono_hook_key'] ?? '');
    $hook = (string) ($info['webHookUrl'] ?? '');
    if ($hook === '') $L[] = 'Webhook у monobank: ❌ <b>НЕ встановлений</b> (банк нікуди не шле операції)';
    elseif ($hook === $want) $L[] = 'Webhook у monobank: ✅ встановлений на сайт';
    else $L[] = 'Webhook у monobank: ⚠️ стоїть ІНША адреса: ' . $e(preg_replace('/k=[^&]+/', 'k=…', $hook));
    $have = [];
    foreach ($info['accounts'] ?? [] as $a) $have[$a['id']] = $a;
    foreach ($accs as $id => $name) if (!isset($have[$id])) $L[] = '⚠️ рахунок ' . $e($name) . ' ' . $mask($id) . ' — у monobank такого вже немає';
    foreach ($have as $id => $a) {
      if (($a['type'] ?? '') === 'fop' && !isset($accs[$id])) {
        $L[] = '⚠️ ФОП-рахунок ' . $mask($id) . ' (' . $e($a['currencyCode'] ?? '') . ') НЕ підключений до бота — його надходження бот пропускає';
      }
    }
  }
}

// 3. журнал webhook: що реально приходило від банку
$log = @file("$data/mono.log", FILE_IGNORE_NEW_LINES) ?: [];
$ev = []; $tgErr = [];
foreach ($log as $ln) {
  if (strpos($ln, ' TG ERROR ') !== false) { $tgErr[] = $ln; continue; }
  $sp = strpos($ln, ' ');
  $j = json_decode(substr($ln, $sp + 1), true);
  if (($j['type'] ?? '') === 'StatementItem') $ev[] = [substr($ln, 0, $sp), $j['data']['account'] ?? '', $j['data']['statementItem'] ?? []];
}
$L[] = 'Журнал webhook: подій від банку всього ' . count($ev) . ($ev ? ', остання ' . date('d.m H:i', strtotime($ev[count($ev) - 1][0])) : ', <b>жодної</b>');
$in = array_values(array_filter($ev, function ($x) { return ($x[2]['amount'] ?? 0) > 0; }));
foreach (array_slice($in, -5) as $x) {
  $it = $x[2];
  $known = isset($accs[$x[1]]);
  $L[] = '  ' . date('d.m H:i', (int) ($it['time'] ?? 0)) . ' +' . number_format(($it['amount'] ?? 0) / 100, 2, ',', ' ')
    . ' · ' . $e(mb_substr(trim(($it['counterName'] ?? '') . ' ' . ($it['description'] ?? '')), 0, 40)) . ($known ? '' : ' · ⚠️ рахунок не в списку бота');
}
if ($tgErr) {
  $L[] = '❌ Помилок відправки в Telegram: ' . count($tgErr) . ', остання:';
  $L[] = '  ' . $e(mb_substr(end($tgErr), 0, 250));
} else {
  $L[] = 'Помилок відправки в Telegram: 0';
}

// 4. для порівняння: надходження ФОП з вигрузки банку (bank_fetch) за 7 днів — чи доходили вони до webhook
$ops = json_decode((string) @file_get_contents("$data/bank_ops.json"), true) ?: [];
$labels = [];
foreach (($cfg['bank_mono'] ?? []) as $t) foreach (($t['accounts'] ?? []) as $accId => $label) if (isset($accs[$accId])) $labels[$label] = 1;
$seenIds = [];
foreach ($ev as $x) $seenIds['mono:' . ($x[2]['id'] ?? '')] = 1;
$miss = []; $tot = 0;
foreach ($ops as $o) {
  if (!is_array($o) || ($o['src'] ?? '') !== 'monobank' || !isset($labels[$o['account'] ?? ''])) continue;
  if (($o['amount'] ?? 0) <= 0 || ($o['ts'] ?? 0) < time() - 7 * 86400) continue;
  $tot++;
  if (!isset($seenIds[$o['id']])) $miss[] = $o;
}
if (!$labels) $L[] = 'Вигрузка банку: рахунки ФОП бота не знайдені серед рахунків вигрузки — порівняти не можу';
else {
  $L[] = "Надходження ФОП за 7 днів у вигрузці банку: $tot, з них НЕ дійшли до webhook: " . count($miss);
  foreach (array_slice($miss, -6) as $o) $L[] = '  ' . $e(substr($o['date'], 0, 5) . ' ' . $o['time']) . ' +' . number_format($o['amount'], 2, ',', ' ') . ' · ' . $e(mb_substr(trim($o['counter'] . ' ' . $o['description']), 0, 40));
}

$text = implode("\n", $L);
@file_put_contents("$data/mono_check.txt", strip_tags($text) . "\n");

$send = function ($tok, $chat, $text) {
  $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 10, 'ignore_errors' => true,
    'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
    'content' => http_build_query(['chat_id' => $chat, 'text' => mb_substr($text, 0, 3900), 'parse_mode' => 'HTML'])]]);
  return (string) @file_get_contents("https://api.telegram.org/bot$tok/sendMessage", false, $ctx);
};
$r = '';
if (!empty($cfg['tg_kasa_token']) && !empty($cfg['tg_kasa_chat'])) $r = $send($cfg['tg_kasa_token'], $cfg['tg_kasa_chat'], $text);
if (strpos($r, '"ok":true') === false && !empty($cfg['tg_token']) && !empty($cfg['tg_chat'])) {
  $send($cfg['tg_token'], $cfg['tg_chat'], "⚠️ Бот «Каса» НЕ зміг надіслати звіт. Відповідь Telegram: " . $e(mb_substr($r ?: 'немає відповіді', 0, 300)) . "\n\n" . $text);
}
