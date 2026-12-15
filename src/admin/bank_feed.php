<?php
// AutoBeam: операції monobank / NovaPay для листа «Банк: выгрузка» у Google-таблиці (читає Apps Script Bank.gs).
// Дані збирає tools/bank_fetch.php (о 9, 13, 17, 21 год). Тут лише віддаємо збережене.
// Auth: заголовок X-AB-Key = sheets_key з ~/autobeam_secrets.php (той самий, що для eBay: php ~/autobeam_repo/tools/setup_api.php sheets).
header('Content-Type: application/json; charset=utf-8');
header('X-Robots-Tag: noindex, nofollow');
header('Cache-Control: no-store');
$home = dirname(__DIR__, 3);
$cfg = @include "$home/autobeam_secrets.php";
$key = (string) ($_SERVER['HTTP_X_AB_KEY'] ?? '');
if (!is_array($cfg) || empty($cfg['sheets_key']) || strlen($key) < 32 || !hash_equals((string) $cfg['sheets_key'], $key)) {
  http_response_code(403); echo '{"error":"forbidden"}'; exit;
}
$data = "$home/autobeam_data";
if (isset($_GET['notify'])) { // POST {"text": "..."} → Telegram-бот «Каса» (підсумок агента / питання)
  if (empty($cfg['tg_kasa_token']) || empty($cfg['tg_kasa_chat'])) { http_response_code(500); echo '{"error":"Kasa bot not set up"}'; exit; }
  $in = json_decode((string) file_get_contents('php://input'), true);
  $text = mb_substr((string) ($in['text'] ?? ''), 0, 4000);
  if ($text === '') { http_response_code(400); echo '{"error":"empty"}'; exit; }
  $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 15, 'ignore_errors' => true,
    'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
    'content' => http_build_query(['chat_id' => $cfg['tg_kasa_chat'], 'text' => $text, 'disable_web_page_preview' => 'true'])]]);
  $r = (string) @file_get_contents("https://api.telegram.org/bot{$cfg['tg_kasa_token']}/sendMessage", false, $ctx);
  echo json_encode(['ok' => strpos($r, '"ok":true') !== false]); exit;
}
$ops = json_decode((string) @file_get_contents("$data/bank_ops.json"), true) ?: [];
$days = max(1, min(60, (int) ($_GET['days'] ?? 7)));
$since = time() - $days * 86400;
$rows = array_values(array_filter($ops, function ($r) use ($since) { return ($r['ts'] ?? 0) >= $since; }));
$status = json_decode((string) @file_get_contents("$data/bank_status.json"), true) ?: null;
echo json_encode(['rows' => $rows, 'status' => $status], JSON_UNESCAPED_UNICODE);
