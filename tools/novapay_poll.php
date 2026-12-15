<?php
// AutoBeam: нові надходження на ФОП NovaPay → Telegram-бот «Каса».
// Запуск: з deploy.sh (кожні 15 хв) і/або окремим cron кожні 5 хв:  php ~/autobeam_repo/tools/novapay_poll.php
// Налаштування: php ~/autobeam_repo/tools/setup_api.php novapay
// Одночасно працює лише один процес (flock) — інакше два процеси зіпсували б одноразовий refresh-токен.

if (PHP_SAPI !== 'cli') exit;
date_default_timezone_set('Europe/Kyiv');
require __DIR__ . '/novapay_lib.php';
$home = np_home();
$cfg = @include "$home/autobeam_secrets.php";
if (!is_array($cfg) || empty($cfg['novapay_login']) || empty($cfg['novapay_accounts'])) { if (in_array('--debug', $argv, true)) echo "NovaPay не налаштовано: немає novapay_login / novapay_accounts у ~/autobeam_secrets.php → php ~/autobeam_repo/tools/setup_api.php novapay\n"; exit(0); } // не налаштовано
$quiet = in_array('--init', $argv, true); // лише позначити наявне як бачене, без повідомлень
$debug = in_array('--debug', $argv, true); // показати всі платежі за 3 дні і чому кожен (не) пішов у бот; нічого не надсилає й не позначає
// Власник 15.12: у бот «Каса» — лише надходження на ФОП monobank (авансы). NovaPay ФОП тепер іде в касу через
// tools/bank_fetch.php → лист «Банк: выгрузка» → агент → особистий бот каси (KassaBot.gs). Увімкнути знову: 'novapay_to_kasa' => true у secrets.
if (empty($cfg['novapay_to_kasa']) && !$quiet && !$debug) exit(0);

$lock = fopen("$home/autobeam_data/novapay.lock", 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) { if ($debug) echo "Зараз уже працює інший запуск — повторіть за хвилину\n"; exit(0); }

$seenF = "$home/autobeam_data/novapay_seen.json";
$seen = is_file($seenF) ? (json_decode((string) file_get_contents($seenF), true) ?: []) : [];
$log = function ($s) use ($home) { @file_put_contents("$home/autobeam_data/novapay.log", date('c') . " $s\n", FILE_APPEND | LOCK_EX); };
$tg = function ($text) use ($cfg) {
  if (empty($cfg['tg_kasa_token']) || empty($cfg['tg_kasa_chat'])) return false;
  $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 15, 'ignore_errors' => true,
    'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
    'content' => http_build_query(['chat_id' => $cfg['tg_kasa_chat'], 'text' => $text, 'parse_mode' => 'HTML'])]]);
  return strpos((string) @file_get_contents("https://api.telegram.org/bot{$cfg['tg_kasa_token']}/sendMessage", false, $ctx), '"ok":true') !== false;
};
$e = function ($s) { return htmlspecialchars(trim((string) $s), ENT_QUOTES); };
$money = function ($v) { return number_format((float) $v, 2, ',', ' '); };

try {
  $jwt = np_jwt($cfg['novapay_login']);
  $from = date('d.m.Y', time() - ($debug ? 3 : 1) * 86400);
  $to = date('d.m.Y');
  foreach ($cfg['novapay_accounts'] as $accId => $acc) {
    $new = [];
    $list = np_payments($jwt, $accId, $from, $to);
    if ($debug) {
      echo "Рахунок $accId ({$acc['label']}, {$acc['iban']}): платежів за {$from}–{$to}: " . count($list) . "\n";
      if (!$list) echo '  сира відповідь: ' . mb_substr(preg_replace('/\s+/', ' ', $GLOBALS['np_last_raw'] ?? ''), 0, 600) . "\n";
      foreach ($list as $p) {
        $why = strcasecmp($p['CreditCodeIBAN'], $acc['iban']) !== 0 ? 'не на наш рахунок (списання?)'
          : ((float) $p['Amount'] <= 0 ? 'сума ≤ 0' : (($p['StatusDocumentId'] !== '' && !in_array((int) $p['StatusDocumentId'], [8, 9], true)) ? 'статус ' . $p['StatusDocumentId'] . ' ' . $p['StatusDocument']
          : (isset($seen[np_key($p)]) ? 'вже надсилали' : 'НОВЕ → піде в бот')));
        echo '  ' . ($p['DayDate'] ?: $p['OrgDate']) . ' | ' . $p['Amount'] . ' ' . $p['CurrencyTag'] . ' | ' . mb_substr($p['DebitName'], 0, 30) . ' → ' . mb_substr($p['CreditName'], 0, 30) . ' (' . $p['CreditCodeIBAN'] . ') | ' . mb_substr($p['Purpose'], 0, 70) . ' | ' . $why . "\n";
      }
      continue;
    }
    foreach ($list as $p) {
      if (!np_is_incoming($p, $acc['iban'])) continue;
      $k = np_key($p);
      if (isset($seen[$k])) continue;
      $seen[$k] = time();
      $new[] = $p;
    }
    if (!$new || $quiet) continue;
    $rest = null;
    try { $rest = np_rest($jwt, $accId); } catch (Exception $x) { $log('rest: ' . $x->getMessage()); }
    foreach ($new as $p) {
      $lines = ['💰 <b>+' . $money($p['Amount']) . ' ' . ($p['CurrencyTag'] === 'UAH' || $p['CurrencyTag'] === '' ? 'грн' : $e($p['CurrencyTag'])) . '</b> · ' . $e($acc['label'])];
      if ($p['DebitName'] !== '') $lines[] = 'Від: ' . $e($p['DebitName']) . ($p['DebitCodeIBAN'] ? ' (…' . $e(substr($p['DebitCodeIBAN'], -6)) . ')' : '');
      if ($p['Purpose'] !== '') $lines[] = $e(mb_substr($p['Purpose'], 0, 300));
      if ((int) $p['StatusDocumentId'] === 9) $lines[] = '⏳ попередньо проведено NovaPay';
      $lines[] = ($rest !== null ? 'Залишок: ' . $money($rest) . ' грн · ' : '') . ($p['DayDate'] ?: $p['OrgDate']);
      if (!$tg(implode("\n", $lines))) $log('TG ERROR ' . np_key($p));
    }
  }
  if ($debug) { echo "Журнал (останні рядки):\n"; echo implode('', array_slice(@file("$home/autobeam_data/novapay.log") ?: ['  (порожньо)' . "\n"], -8)); exit(0); }
  // зберігаємо лише останні 60 днів
  $seen = array_filter($seen, function ($t) { return $t > time() - 60 * 86400; });
  file_put_contents($seenF, json_encode($seen), LOCK_EX);
  @unlink("$home/autobeam_data/novapay_failed");
} catch (Exception $x) {
  $log('ERROR ' . $x->getMessage());
  // одне повідомлення на серію помилок
  if (!is_file("$home/autobeam_data/novapay_failed")) {
    touch("$home/autobeam_data/novapay_failed");
    $tg('⚠️ NovaPay: не вдалося отримати виписку (' . $e($x->getMessage()) . ').' . "\n"
      . 'Якщо помилка про токен — згенеруйте новий Refresh Token у Бізнес-хабі і запустіть: php ~/autobeam_repo/tools/setup_api.php novapay');
  }
  if ($quiet || $debug) { fwrite(STDERR, 'ПОМИЛКА: ' . $x->getMessage() . "\n"); exit(1); }
}
