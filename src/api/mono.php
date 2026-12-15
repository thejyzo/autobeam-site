<?php
// AutoBeam: webhook monobank → Telegram-бот «Каса» (надходження на рахунок ФОП).
// Monobank шле сюди кожну операцію (POST, JSON StatementItem) і перевіряє адресу GET-запитом (має бути 200).
// Налаштування: php ~/autobeam_repo/tools/setup_api.php mono   (токен, рахунки, бот, ключ адреси — у ~/autobeam_secrets.php)
// Сирі події пишуться в ~/autobeam_data/mono.log — для майбутньої автоматичної звірки «Каси».

date_default_timezone_set('Europe/Kyiv');
$home = dirname(__DIR__, 3); // /home/<user>  (www/api -> www -> autobeam.com.ua -> home)
$cfg = @include "$home/autobeam_secrets.php";
if (!is_array($cfg) || empty($cfg['mono_hook_key']) || !hash_equals($cfg['mono_hook_key'], (string) ($_GET['k'] ?? ''))) {
  http_response_code(404); exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') { echo 'ok'; exit; } // перевірка адреси від monobank

$raw = (string) file_get_contents('php://input');
$ev = json_decode($raw, true);
@mkdir("$home/autobeam_data", 0700, true);
@file_put_contents("$home/autobeam_data/mono.log", date('c') . ' ' . $raw . "\n", FILE_APPEND | LOCK_EX);
echo 'ok';
if (function_exists('fastcgi_finish_request')) fastcgi_finish_request(); // відповідаємо банку одразу

if (($ev['type'] ?? '') !== 'StatementItem') exit;
$acc = (string) ($ev['data']['account'] ?? '');
$it = $ev['data']['statementItem'] ?? [];
$accounts = $cfg['mono_accounts'] ?? [];
if (!isset($accounts[$acc]) || empty($it['id'])) exit;
$amount = (int) ($it['amount'] ?? 0);
if ($amount <= 0 && empty($cfg['mono_outgoing'])) exit; // поки лише надходження
// бот «Каса» — лише аванси: наложки/реєстри NovaPay і Нової пошти не надсилаємо
$np = ($it['counterName'] ?? '') . ' ' . ($it['description'] ?? '') . ' ' . ($it['comment'] ?? '');
if (empty($cfg['mono_kasa_np']) && preg_match('/nova\s*pay|новапей|нова\s*пошта|нова\s*пей|реєстр|наклад/iu', $np)) exit;

// без дублів (monobank може повторити подію)
$seenF = "$home/autobeam_data/mono_seen.json";
$fh = fopen($seenF, 'c+');
if ($fh && flock($fh, LOCK_EX)) {
  $seen = json_decode((string) stream_get_contents($fh), true) ?: [];
  if (in_array($it['id'], $seen, true)) { flock($fh, LOCK_UN); exit; }
  $seen[] = $it['id'];
  $seen = array_slice($seen, -500);
  ftruncate($fh, 0); rewind($fh); fwrite($fh, json_encode($seen)); flock($fh, LOCK_UN);
}
if ($fh) fclose($fh);

$money = function ($kop) { return number_format(abs($kop) / 100, 2, ',', ' '); };
$cur = [980 => 'грн', 840 => '$', 978 => '€'][$it['currencyCode'] ?? 980] ?? '';
$e = function ($s) { return htmlspecialchars(trim((string) $s), ENT_QUOTES); };

$desc = trim((string) ($it['description'] ?? ''));
$comment = trim((string) ($it['comment'] ?? ''));
$who = trim((string) ($it['counterName'] ?? ''));
$lines = [($amount > 0 ? '💰 <b>+' : '➖ <b>−') . $money($amount) . " $cur</b> · " . $e($accounts[$acc])];
if ($who !== '') $lines[] = 'Від: ' . $e($who) . (!empty($it['counterIban']) ? ' (…' . $e(substr($it['counterIban'], -6)) . ')' : '');
$d2 = trim(preg_replace('/^(Від|From):\s*/u', '', $desc));
if ($d2 !== '' && ($who === '' || mb_stripos($who, $d2) === false)) $lines[] = $e($desc);
if ($comment !== '' && $comment !== $desc) $lines[] = '💬 ' . $e($comment);
if (!empty($it['hold'])) $lines[] = '⏳ ще в обробці банку';
$lines[] = 'Залишок: ' . $money((int) ($it['balance'] ?? 0)) . " $cur · " . date('d.m H:i', (int) ($it['time'] ?? time()));

if (!empty($cfg['tg_kasa_token']) && !empty($cfg['tg_kasa_chat'])) {
  $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 8, 'ignore_errors' => true,
    'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
    'content' => http_build_query(['chat_id' => $cfg['tg_kasa_chat'], 'text' => implode("\n", $lines), 'parse_mode' => 'HTML'])]]);
  $r = @file_get_contents("https://api.telegram.org/bot{$cfg['tg_kasa_token']}/sendMessage", false, $ctx);
  if (!$r || strpos($r, '"ok":true') === false) {
    @file_put_contents("$home/autobeam_data/mono.log", date('c') . ' TG ERROR ' . substr((string) $r, 0, 300) . "\n", FILE_APPEND | LOCK_EX);
  }
}
