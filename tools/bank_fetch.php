<?php
// AutoBeam: щоденна вигрузка ВСІХ операцій (надходження і витрати) з monobank і NovaPay для звірки «Кассы».
// Результат: ~/autobeam_data/bank_ops.json → віддає src/admin/bank_feed.php → Apps Script Bank.gs пише в лист «Банк: выгрузка»
// → щоденний агент Claude розносить операції в «Кассу».
//
// Запуск: з deploy.sh (кожні 10–15 хв) у фоні; реально працює кілька разів на день — о 9, 13, 17 і 21 год (Київ), раз на слот.
//   php ~/autobeam_repo/tools/bank_fetch.php            — звичайний запуск (по слотах)
//   php ~/autobeam_repo/tools/bank_fetch.php --force    — зараз, за останні 3 дні
//   php ~/autobeam_repo/tools/bank_fetch.php --force --days=10
// Налаштування рахунків monobank: php ~/autobeam_repo/tools/setup_api.php bank  (можна кілька токенів — Анастасія, Сергій)
// Лише ЧИТАННЯ: жодних платежів не створює.

if (PHP_SAPI !== 'cli') exit;
date_default_timezone_set('Europe/Kyiv');
require __DIR__ . '/novapay_lib.php';
$home = np_home();
$data = "$home/autobeam_data";
@mkdir($data, 0700, true);
$cfg = @include "$home/autobeam_secrets.php";
if (!is_array($cfg)) exit(0);

$force = in_array('--force', $argv, true);
$days = 3;
foreach ($argv as $a) if (preg_match('/^--days=(\d+)$/', $a, $m)) $days = max(1, min(31, (int) $m[1]));

$lastF = "$data/bank_last_run";
$slots = [9, 13, 17, 21];
$h = (int) date('G');
$slot = null;
foreach ($slots as $s) if ($h >= $s) $slot = $s;
$slotKey = $slot === null ? null : date('Y-m-d') . ' ' . $slot;
if (!$force) {
  if ($slotKey === null) exit(0);                                         // ще не настав перший слот дня
  if (trim((string) @file_get_contents($lastF)) === $slotKey) exit(0);   // цей слот уже відпрацював
}
$lock = fopen("$data/bank_fetch.lock", 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) exit(0);
$log = function ($s) use ($data) { @file_put_contents("$data/bank.log", date('c') . " $s\n", FILE_APPEND | LOCK_EX); };

$opsF = "$data/bank_ops.json";
$ops = is_file($opsF) ? (json_decode((string) file_get_contents($opsF), true) ?: []) : [];
$from = time() - $days * 86400;
$to = time();
$added = 0;
$errors = [];
$balances = []; // поточні залишки, яких немає в операціях (NovaPay ФОП)
$put = function ($r) use (&$ops, &$added) {
  if (!isset($ops[$r['id']])) $added++;
  $ops[$r['id']] = $r; // оновлюємо (hold → проведено, статус NovaPay)
};

// ---------- monobank (особистий API: /personal/statement, ліміт 1 запит на 60 с на токен) ----------
$mono = function ($path, $tok) {
  $ctx = stream_context_create(['http' => ['method' => 'GET', 'timeout' => 30, 'ignore_errors' => true, 'header' => "X-Token: $tok\r\n"]]);
  $r = @file_get_contents("https://api.monobank.ua$path", false, $ctx);
  preg_match('#^HTTP/\S+ (\d+)#', $http_response_header[0] ?? '', $m);
  return [(int) ($m[1] ?? 0), json_decode((string) $r, true), (string) $r];
};
$cur = [980 => 'UAH', 840 => 'USD', 978 => 'EUR', 985 => 'PLN', 826 => 'GBP'];
foreach (($cfg['bank_mono'] ?? []) as $ti => $t) {
  $first = true;
  foreach (($t['accounts'] ?? []) as $accId => $label) {
    if (!$first) sleep(61);
    $first = false;
    $code = 0;
    for ($try = 0; $try < 2; $try++) {
      [$code, $list, $raw] = $mono("/personal/statement/$accId/$from/$to", $t['token']);
      if ($code !== 429) break;
      sleep(61);
    }
    if ($code !== 200 || !is_array($list)) { $errors[] = "mono $label: HTTP $code " . substr($raw, 0, 120); continue; }
    foreach ($list as $it) {
      $acur = $cur[$t['currency'][$accId] ?? 980] ?? 'UAH';
      $put([
        'id' => 'mono:' . $it['id'],
        'src' => 'monobank',
        'ts' => (int) $it['time'],
        'date' => date('d.m.Y', (int) $it['time']),
        'time' => date('H:i', (int) $it['time']),
        'account' => $label,
        'amount' => round(((int) $it['amount']) / 100, 2),
        'currency' => $acur,
        'op_amount' => round(((int) ($it['operationAmount'] ?? $it['amount'])) / 100, 2),
        'op_currency' => $cur[$it['currencyCode'] ?? 980] ?? (string) ($it['currencyCode'] ?? ''),
        'description' => trim((string) ($it['description'] ?? '')),
        'mcc' => (string) ($it['mcc'] ?? ''),
        'counter' => trim((string) ($it['counterName'] ?? '')),
        'counter_iban' => trim((string) ($it['counterIban'] ?? '')),
        'comment' => trim((string) ($it['comment'] ?? '')),
        'cashback' => round(((int) ($it['cashbackAmount'] ?? 0)) / 100, 2),
        'commission' => round(((int) ($it['commissionRate'] ?? 0)) / 100, 2),
        'balance' => round(((int) ($it['balance'] ?? 0)) / 100, 2),
        'hold' => !empty($it['hold']),
      ]);
    }
  }
}

// ---------- NovaPay ФОП (Бізнес-кабінет API, SOAP) ----------
if (!empty($cfg['novapay_login']) && !empty($cfg['novapay_accounts'])) {
  try {
    // np_jwt крутить одноразовий refresh-токен; novapay_poll.php тримає власний lock — чекаємо, поки він закінчить
    $npLock = fopen("$data/novapay.lock", 'c');
    if ($npLock) flock($npLock, LOCK_EX);
    $jwt = np_jwt($cfg['novapay_login']);
    foreach ($cfg['novapay_accounts'] as $accId => $acc) {
      foreach (np_payments($jwt, $accId, date('d.m.Y', $from), date('d.m.Y', $to)) as $p) {
        if ($p['StatusDocumentId'] !== '' && !in_array((int) $p['StatusDocumentId'], [8, 9], true)) continue; // лише проведені
        $in = strcasecmp($p['CreditCodeIBAN'], $acc['iban']) === 0;
        $d = $p['DayDate'] ?: $p['OrgDate'];
        $ts = ($dt = DateTime::createFromFormat('d.m.Y', substr($d, 0, 10))) ? $dt->getTimestamp() : time();
        $put([
          'id' => 'np:' . np_key($p),
          'src' => 'novapay',
          'ts' => $ts,
          'date' => substr($d, 0, 10),
          'time' => substr((string) $p['Created'], 11, 5),
          'account' => $acc['label'],
          'amount' => ($in ? 1 : -1) * abs((float) $p['Amount']),
          'currency' => $p['CurrencyTag'] ?: 'UAH',
          'op_amount' => ($in ? 1 : -1) * abs((float) $p['Amount']),
          'op_currency' => $p['CurrencyTag'] ?: 'UAH',
          'description' => mb_substr($p['Purpose'], 0, 400),
          'mcc' => '',
          'counter' => $in ? $p['DebitName'] : $p['CreditName'],
          'counter_iban' => $in ? $p['DebitCodeIBAN'] : $p['CreditCodeIBAN'],
          'comment' => '',
          'cashback' => 0,
          'commission' => 0,
          'balance' => null,
          'hold' => (int) $p['StatusDocumentId'] === 9,
        ]);
      }
    }
    foreach ($cfg['novapay_accounts'] as $accId => $acc) {
      try { $balances[$acc['label']] = ['amount' => np_rest($jwt, $accId), 'at' => date('d.m.Y H:i')]; }
      catch (Exception $x) { $errors[] = "NovaPay залишок {$acc['label']}: " . $x->getMessage(); }
    }
    if ($npLock) { flock($npLock, LOCK_UN); fclose($npLock); }
  } catch (Exception $x) {
    $errors[] = 'NovaPay: ' . $x->getMessage();
  }
}

// зберігаємо 60 днів
$ops = array_filter($ops, function ($r) { return ($r['ts'] ?? 0) > time() - 60 * 86400; });
uasort($ops, function ($a, $b) { return ($a['ts'] <=> $b['ts']) ?: strcmp($a['id'], $b['id']); });
$tmp = "$opsF.tmp";
file_put_contents($tmp, json_encode($ops, JSON_UNESCAPED_UNICODE), LOCK_EX);
chmod($tmp, 0600);
rename($tmp, $opsF);
file_put_contents("$data/bank_status.json", json_encode(['run' => date('c'), 'days' => $days, 'added' => $added, 'errors' => $errors, 'balances' => $balances], JSON_UNESCAPED_UNICODE));
if ((!$errors || $force) && $slotKey !== null) file_put_contents($lastF, $slotKey); // з помилками — повторимо при наступному запуску cron
$log("days=$days added=$added total=" . count($ops) . ($errors ? ' ERRORS: ' . implode(' | ', $errors) : ''));
if ($force) echo "Нових операцій: $added, усього збережено: " . count($ops) . ($errors ? "\nПомилки:\n  " . implode("\n  ", $errors) : '') . "\n";
if ($force) foreach ($balances as $l => $b) echo "Залишок $l: " . number_format($b['amount'], 2, ',', ' ') . " ({$b['at']})\n";
