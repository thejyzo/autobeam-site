<?php
// AutoBeam: читає з OLX (лише читання) оголошення, на які посилається файл правок, → ~/autobeam_data/olx_fetch.json
// Запуск: php ~/autobeam_repo/tools/olx_fetch.php data/fixes/<файл>.json
// У файлі правок поле "olx" — числовий id оголошення (911405566) або код з посилання (ID10skAZ).
// Результат: {"<як у файлі>": {id, status, title, description, images:[url], part_num, price, currency, url}}
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/olx_api.php';
$home = getenv('HOME') ?: dirname(__DIR__, 2);
$fix = $argv[1] ?? '';
if ($fix === '' || !is_file($fix)) exit("Вкажіть файл правок: php tools/olx_fetch.php data/fixes/<файл>.json\n");
$steps = json_decode((string) file_get_contents($fix), true);
if (!is_array($steps)) exit("❌ Файл правок не читається як JSON\n");
$refs = [];
foreach ($steps as $s) if (!empty($s['olx'])) $refs[(string) $s['olx']] = true;
if (!$refs) exit("У файлі немає посилань на OLX\n");

try { $tok = olx_token(); } catch (Exception $e) { exit('❌ OLX: ' . $e->getMessage() . "\n"); }

// коди з посилань (IDxxxx) → числовий id через список наших оголошень
$list = [];
for ($off = 0; $off < 5000; $off += 50) {
  [$c, $j] = olx_http('GET', "/api/partner/adverts?offset=$off&limit=50", $tok);
  if ($c !== 200) exit("❌ OLX adverts HTTP $c\n");
  foreach ($j['data'] ?? [] as $a) $list[] = $a;
  if (count($j['data'] ?? []) < 50) break;
}
file_put_contents("$home/autobeam_data/olx_ads.json", json_encode(array_map(function ($a) {
  return ['id' => (string) $a['id'], 'status' => $a['status'] ?? '', 'title' => $a['title'] ?? '',
          'price' => $a['price']['value'] ?? null, 'currency' => $a['price']['currency'] ?? '', 'url' => $a['url'] ?? ''];
}, $list), JSON_UNESCAPED_UNICODE));

$out = []; $bad = 0;
foreach (array_keys($refs) as $ref) {
  $id = $ref;
  if (!ctype_digit((string) $ref)) {
    $id = '';
    foreach ($list as $a) if (preg_match('/-' . preg_quote($ref, '/') . '\.html/i', (string) ($a['url'] ?? ''))) { $id = (string) $a['id']; break; }
    if ($id === '') { echo "!! $ref: такого оголошення немає серед наших на OLX\n"; $bad++; continue; }
  }
  [$c, $j] = olx_http('GET', '/api/partner/adverts/' . $id, $tok);
  $a = $j['data'] ?? null;
  if ($c !== 200 || !$a) { echo "!! $ref ($id): OLX HTTP $c\n"; $bad++; continue; }
  $imgs = [];
  foreach ($a['images'] ?? [] as $im) {
    $u = (string) ($im['url'] ?? '');
    if (preg_match('#olxcdn\.com(?::\d+)?/v1/files/([^/;]+)/image#', $u, $m)) $imgs[] = 'https://ireland.apollo.olxcdn.com/v1/files/' . $m[1] . '/image';
  }
  $pn = '';
  foreach ($a['attributes'] ?? [] as $at) if (($at['code'] ?? '') === 'part_num') $pn = (string) ($at['value'] ?? '');
  $out[$ref] = ['id' => (string) $a['id'], 'status' => $a['status'] ?? '', 'title' => $a['title'] ?? '', 'description' => $a['description'] ?? '',
                'images' => $imgs, 'part_num' => $pn, 'price' => $a['price']['value'] ?? null, 'currency' => $a['price']['currency'] ?? '', 'url' => $a['url'] ?? ''];
  echo "OK $ref → {$a['id']} · " . ($a['status'] ?? '') . ' · фото ' . count($imgs) . ' · ' . ($a['title'] ?? '') . "\n";
}
file_put_contents("$home/autobeam_data/olx_fetch.json", json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
echo "\nПрочитано оголошень: " . count($out) . ($bad ? ", з помилкою: $bad" : '') . "\nДалі: python3 tools/sverka_apply.py $fix\n";
