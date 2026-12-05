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
if (!is_array($cfg) || empty($cfg['novapay_login']) || empty($cfg['novapay_accounts'])) exit(0); // не налаштовано
$quiet = in_array('--init', $argv, true); // лише позначити наявне як бачене, без повідомлень

$lock = fopen("$home/autobeam_data/novapay.lock", 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) exit(0);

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
  $from = date('d.m.Y', time() - 86400);
  $to = date('d.m.Y');
  foreach ($cfg['novapay_accounts'] as $accId => $acc) {
    $new = [];
    foreach (np_payments($jwt, $accId, $from, $to) as $p) {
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
  if ($quiet) { fwrite(STDERR, $x->getMessage() . "\n"); exit(1); }
}
