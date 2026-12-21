<?php
// AutoBeam: сторож webhook monobank для бота «Каса» (@autobeam_kasa_bot).
// monobank сам ВИМИКАЄ webhook, якщо сайт тричі (за ~11 хв) не відповів за 5 с. Тоді бот мовчить.
// Раз на годину (з deploy.sh) перевіряє client-info; якщо webhook знятий або стоїть не наш —
//   1) ставить наш адрес назад (POST /personal/webhook — та сама адреса, що й при налаштуванні);
//   2) досилає в бот надходження ФОП, які банк не надіслав (з виписки: від останньої події в журналі, максимум 3 доби);
//   3) пише в чат «Каса», що webhook відновлено. Якщо відновити не вдалося — пише про це (раз на збій).
//   php ~/autobeam_repo/tools/mono_watch.php --force   — перевірити зараз
// Читає виписку і ставить webhook; жодних платежів не створює.

if (PHP_SAPI !== 'cli') exit;
date_default_timezone_set('Europe/Kyiv');
$home = getenv('HOME') ?: dirname(__DIR__, 2);
$data = "$home/autobeam_data";
$cfg = @include "$home/autobeam_secrets.php";
if (!is_array($cfg) || empty($cfg['mono_token']) || empty($cfg['mono_hook_key'])) exit(0);

$lastF = "$data/mono_watch_last";
$slot = date('Y-m-d H');
if (!in_array('--force', $argv, true) && trim((string) @file_get_contents($lastF)) === $slot) exit(0);
$lock = fopen("$data/mono_watch.lock", 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) exit(0);
@file_put_contents($lastF, $slot);
$log = function ($s) use ($data) { @file_put_contents("$data/mono_watch.log", date('c') . " $s\n", FILE_APPEND | LOCK_EX); };

$tok = $cfg['mono_token'];
$want = 'https://autobeam.com.ua/api/mono.php?k=' . $cfg['mono_hook_key'];
$accs = $cfg['mono_accounts'] ?? [];

$mono = function ($method, $path, $body = null) use ($tok) {
  for ($try = 0; $try < 3; $try++) {
    $h = "X-Token: $tok\r\n" . ($body !== null ? "Content-Type: application/json\r\n" : '');
    $ctx = stream_context_create(['http' => ['method' => $method, 'timeout' => 20, 'ignore_errors' => true, 'header' => $h,
      'content' => $body !== null ? json_encode($body) : '']]);
    $raw = @file_get_contents("https://api.monobank.ua$path", false, $ctx);
    $code = isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', $http_response_header[0], $m) ? (int) $m[1] : 0;
    if ($code !== 429) return [$code, json_decode((string) $raw, true), (string) $raw];
    sleep(62); // monobank: 1 запит на хвилину
  }
  return [$code, null, (string) $raw];
};
$tg = function ($text) use ($cfg) {
  if (empty($cfg['tg_kasa_token']) || empty($cfg['tg_kasa_chat'])) return false;
  $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 10, 'ignore_errors' => true,
    'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
    'content' => http_build_query(['chat_id' => $cfg['tg_kasa_chat'], 'text' => mb_substr($text, 0, 3900), 'parse_mode' => 'HTML'])]]);
  return strpos((string) @file_get_contents("https://api.telegram.org/bot{$cfg['tg_kasa_token']}/sendMessage", false, $ctx), '"ok":true') !== false;
};
$e = function ($s) { return htmlspecialchars(trim((string) $s), ENT_QUOTES); };

[$code, $info, $raw] = $mono('GET', '/personal/client-info');
if ($code !== 200 || !is_array($info)) { $log("client-info HTTP $code " . substr($raw, 0, 150)); exit(0); }
$hook = (string) ($info['webHookUrl'] ?? '');
if ($hook === $want) { @unlink("$data/mono_watch_failed"); exit(0); }   // усе гаразд

$was = $hook === '' ? 'не встановлений' : 'стояла інша адреса';
$log("webhook: $was → ставлю наш");
sleep(61);
[$c2, , $r2] = $mono('POST', '/personal/webhook', ['webHookUrl' => $want]);
if ($c2 !== 200) {
  $log("POST webhook HTTP $c2 " . substr($r2, 0, 150));
  if (!file_exists("$data/mono_watch_failed")) {
    touch("$data/mono_watch_failed");
    $tg("⚠️ <b>monobank: webhook знятий</b> ($was), відновити не вдалося (HTTP $c2). Повідомлення про надходження ФОП зараз НЕ приходять. Спробую ще раз через годину.");
  }
  exit(0);
}
@unlink("$data/mono_watch_failed");
$log('webhook відновлено');

// досилання пропущених: від останньої події в журналі webhook (не раніше ніж 3 доби тому)
$since = time() - 3 * 86400;
foreach (@file("$data/mono.log", FILE_IGNORE_NEW_LINES) ?: [] as $ln) {
  $sp = strpos($ln, ' ');
  $j = json_decode(substr($ln, $sp + 1), true);
  if (($j['type'] ?? '') === 'StatementItem') $since = max($since, (int) ($j['data']['statementItem']['time'] ?? 0));
}
$seenF = "$data/mono_seen.json";
$seen = json_decode((string) @file_get_contents($seenF), true) ?: [];
$sent = 0; $skipped = 0; $msgs = [];
foreach ($accs as $accId => $accName) {
  sleep(61);
  [$c3, $list, $r3] = $mono('GET', "/personal/statement/$accId/" . ($since + 1) . '/' . time());
  if ($c3 !== 200 || !is_array($list)) { $log("statement $accId HTTP $c3 " . substr($r3, 0, 150)); continue; }
  usort($list, function ($a, $b) { return ($a['time'] ?? 0) <=> ($b['time'] ?? 0); });
  foreach ($list as $it) {
    if (empty($it['id']) || in_array($it['id'], $seen, true)) continue;
    $amount = (int) ($it['amount'] ?? 0);
    if ($amount <= 0) continue;
    $np = ($it['counterName'] ?? '') . ' ' . ($it['description'] ?? '') . ' ' . ($it['comment'] ?? '');
    if (empty($cfg['mono_kasa_np']) && preg_match('/nova\s*pay|новапей|нова\s*пошта|нова\s*пей|реєстр|наклад/iu', $np)) { $skipped++; continue; }
    $cur = [980 => 'грн', 840 => '$', 978 => '€'][$it['currencyCode'] ?? 980] ?? '';
    $who = trim((string) ($it['counterName'] ?? ''));
    $desc = trim((string) ($it['description'] ?? ''));
    $comment = trim((string) ($it['comment'] ?? ''));
    $L = ['💰 <b>+' . number_format($amount / 100, 2, ',', ' ') . " $cur</b> · " . $e($accName) . ' · 🕓 <i>пропущене</i>'];
    if ($who !== '') $L[] = 'Від: ' . $e($who) . (!empty($it['counterIban']) ? ' (…' . $e(substr($it['counterIban'], -6)) . ')' : '');
    $d2 = trim(preg_replace('/^(Від|From):\s*/u', '', $desc));
    if ($d2 !== '' && ($who === '' || mb_stripos($who, $d2) === false)) $L[] = $e($desc);
    if ($comment !== '' && $comment !== $desc) $L[] = '💬 ' . $e($comment);
    $L[] = 'Залишок: ' . number_format(((int) ($it['balance'] ?? 0)) / 100, 2, ',', ' ') . " $cur · " . date('d.m H:i', (int) $it['time']);
    $msgs[] = implode("\n", $L);
    $seen[] = $it['id'];
  }
}
@file_put_contents($seenF, json_encode(array_slice($seen, -500)), LOCK_EX);

$head = "🔧 <b>monobank знову надсилає операції</b>: webhook був знятий банком ($was), відновлено " . date('d.m H:i') . '.';
$head .= $msgs ? "\nНадходження ФОП, які пропустили за цей час (" . count($msgs) . '), — нижче.' : "\nПропущених надходжень ФОП немає.";
if ($skipped) $head .= "\n(Наложки/реєстри NovaPay і Нової пошти не надсилаю, як і завжди: $skipped.)";
$tg($head);
foreach ($msgs as $m) { if ($tg($m)) $sent++; usleep(400000); }
$log("досилання: " . count($msgs) . ", надіслано $sent, пропущено наложок $skipped, з " . date('d.m H:i', $since));
