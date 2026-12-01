<?php
// Службове повідомлення в Telegram (той самий бот і чат, що й заявки з сайту).
// Використання: php server/notify.php "текст"
$cfg = @include getenv('HOME') . '/autobeam_secrets.php';
if (!is_array($cfg) || empty($cfg['tg_token']) || empty($cfg['tg_chat'])) { fwrite(STDERR, "no tg config\n"); exit(1); }
$text = $argv[1] ?? '';
if ($text === '') exit(1);
$ctx = stream_context_create(['http' => ['method' => 'POST', 'header' => 'Content-Type: application/x-www-form-urlencoded',
  'content' => http_build_query(['chat_id' => $cfg['tg_chat'], 'text' => mb_substr($text, 0, 3500)]), 'timeout' => 8]]);
exit(@file_get_contents("https://api.telegram.org/bot{$cfg['tg_token']}/sendMessage", false, $ctx) ? 0 : 1);
