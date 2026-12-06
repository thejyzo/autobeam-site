<?php
// AutoBeam: усі оголошення OLX-акаунта (лише читання) → ~/autobeam_data/olx_ads.json  [{id, status, title, price, currency, url}]
// Використовує tools/stock_audit.py. Запуск окремо: php ~/autobeam_repo/tools/olx_ads_dump.php
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/olx_api.php';
$home = getenv('HOME') ?: dirname(__DIR__, 2);
try { $tok = olx_token(); } catch (Exception $e) { fwrite(STDERR, 'OLX: ' . $e->getMessage() . "\n"); exit(1); }
$out = [];
for ($off = 0; $off < 5000; $off += 50) {
  [$c, $j] = olx_http('GET', "/api/partner/adverts?offset=$off&limit=50", $tok);
  if ($c !== 200) { fwrite(STDERR, "OLX adverts HTTP $c\n"); exit(1); }
  $rows = $j['data'] ?? [];
  foreach ($rows as $a) {
    $out[] = ['id' => (string) $a['id'], 'status' => $a['status'] ?? '', 'title' => $a['title'] ?? '',
      'price' => $a['price']['value'] ?? null, 'currency' => $a['price']['currency'] ?? '', 'url' => $a['url'] ?? ''];
  }
  if (count($rows) < 50) break;
}
file_put_contents("$home/autobeam_data/olx_ads.json", json_encode($out, JSON_UNESCAPED_UNICODE));
echo "OLX: " . count($out) . " оголошень\n";
