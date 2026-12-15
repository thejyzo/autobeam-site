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
$ops = json_decode((string) @file_get_contents("$data/bank_ops.json"), true) ?: [];
$days = max(1, min(60, (int) ($_GET['days'] ?? 7)));
$since = time() - $days * 86400;
$rows = array_values(array_filter($ops, function ($r) use ($since) { return ($r['ts'] ?? 0) >= $since; }));
$status = json_decode((string) @file_get_contents("$data/bank_status.json"), true) ?: null;
echo json_encode(['rows' => $rows, 'status' => $status], JSON_UNESCAPED_UNICODE);
