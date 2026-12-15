<?php
// AutoBeam: webhook особистого бота каси → Apps Script таблиці Headlights (KassaBot.gs, doPost).
// Telegram шле сюди кожне повідомлення одразу; сервер відповідає 200 і пересилає його у веб-застосунок таблиці
// (сам Apps Script відповідає Telegram редиректом 302, тому напряму вебхук ненадійний).
// Налаштування: php ~/autobeam_repo/tools/setup_api.php kassabot   (токен бота, URL веб-застосунку, ключ — у ~/autobeam_secrets.php)

date_default_timezone_set('Europe/Kyiv');
$home = dirname(__DIR__, 3); // /home/<user>  (www/api -> www -> autobeam.com.ua -> home)
$cfg = @include "$home/autobeam_secrets.php";
$secret = (string) ($_SERVER['HTTP_X_TELEGRAM_BOT_API_SECRET_TOKEN'] ?? '');
if (!is_array($cfg) || empty($cfg['kb_hook_key']) || empty($cfg['kb_gas_url']) || !hash_equals($cfg['kb_hook_key'], $secret)) {
  http_response_code(404); exit;
}
$raw = (string) file_get_contents('php://input');
$u = json_decode($raw, true);
echo 'ok';
if (function_exists('fastcgi_finish_request')) fastcgi_finish_request(); // Telegram отримує 200 одразу
if (!is_array($u)) exit;

$log = function ($s) use ($home) {
  @mkdir("$home/autobeam_data", 0700, true);
  @file_put_contents("$home/autobeam_data/kb_hook.log", date('c') . ' ' . $s . "\n", FILE_APPEND | LOCK_EX);
};

$url = $cfg['kb_gas_url'] . (strpos($cfg['kb_gas_url'], '?') === false ? '?' : '&') . 'k=' . urlencode($cfg['kb_hook_key']);
$ok = false; $body = ''; $code = 0;
for ($try = 0; $try < 2 && !$ok; $try++) {
  $ch = curl_init($url);
  curl_setopt_array($ch, [
    CURLOPT_POST => true, CURLOPT_POSTFIELDS => $raw, CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
    CURLOPT_FOLLOWLOCATION => true, CURLOPT_POSTREDIR => 0, // після 302 — GET на результат (так працює Apps Script)
    CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 90, CURLOPT_CONNECTTIMEOUT => 10,
  ]);
  $body = (string) curl_exec($ch);
  $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
  curl_close($ch);
  $ok = $code === 200 && trim($body) === 'ok';
  if (!$ok && trim($body) === 'busy') sleep(5);
}
if ($ok) exit;
// 'busy' двічі або помилка: повторна доставка того самого update_id у таблиці ігнорується, тому можна просити повторити
$log('FAIL ' . ($u['update_id'] ?? '?') . " http=$code " . substr(preg_replace('/\s+/', ' ', strip_tags($body)), 0, 200));
$chat = $u['message']['chat']['id'] ?? null;
if ($chat && !empty($cfg['kb_bot_token'])) {
  @file_get_contents("https://api.telegram.org/bot{$cfg['kb_bot_token']}/sendMessage", false, stream_context_create(['http' => [
    'method' => 'POST', 'header' => 'Content-Type: application/x-www-form-urlencoded', 'timeout' => 10,
    'content' => http_build_query(['chat_id' => $chat, 'reply_to_message_id' => $u['message']['message_id'] ?? '',
      'text' => "⚠️ Не дійшло до таблиці (код $code). Перевірте в «Кассе», чи внеслося, і за потреби надішліть ще раз."])]]));
}
