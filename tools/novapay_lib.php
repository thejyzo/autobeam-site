<?php
// AutoBeam: NovaPay Бізнес-кабінет API (SOAP, https://business.novapay.ua/Services/ClientAPIService.svc).
// Лише ЧИТАННЯ: авторизація JWT, підприємства, рахунки, залишок, платежі. Методи створення/відкликання платежів тут НЕ реалізовані.
// Refresh Token одноразовий: кожен виклик UserAuthenticationJWT видає новий refresh + сертифікат, старий гасне (grace 120 с).
// Тому стан (refresh, сертифікат, jwt) зберігається атомарно в ~/autobeam_data/novapay_state.json (600) ДО будь-якого іншого запиту.

define('NP_URL', getenv('NP_URL') ?: 'https://business.novapay.ua/Services/ClientAPIService.svc');

function np_home() { return getenv('HOME') ?: dirname(__DIR__, 2); }
function np_state_file() { return np_home() . '/autobeam_data/novapay_state.json'; }

function np_state_load() {
  $f = np_state_file();
  return is_file($f) ? (json_decode((string) file_get_contents($f), true) ?: []) : [];
}

function np_state_save($st) {
  $f = np_state_file();
  @mkdir(dirname($f), 0700, true);
  if (is_file($f)) @copy($f, "$f.bak");
  $tmp = "$f.tmp";
  if (file_put_contents($tmp, json_encode($st, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX) === false) throw new Exception('Не вдалося записати стан NovaPay');
  chmod($tmp, 0600);
  if (!rename($tmp, $f)) throw new Exception('Не вдалося зберегти стан NovaPay');
  @chmod("$f.bak", 0600);
}

// SOAPAction для методу береться з WSDL (кеш ~/autobeam_data/novapay_wsdl.json), запасний варіант — стандартний WCF.
function np_action($method) {
  static $map = null;
  $f = np_home() . '/autobeam_data/novapay_wsdl.json';
  if ($map === null) {
    $map = is_file($f) && filemtime($f) > time() - 7 * 86400 ? (json_decode((string) file_get_contents($f), true) ?: []) : [];
    if (!$map) {
      $w = (string) @file_get_contents(NP_URL . '?wsdl', false, stream_context_create(['http' => ['timeout' => 30]]));
      if (preg_match_all('#<wsdl:operation name="(\w+)">\s*<soap:operation soapAction="([^"]+)"#', $w, $m, PREG_SET_ORDER)) {
        foreach ($m as $x) $map[$x[1]] = $x[2];
        @file_put_contents($f, json_encode($map));
      }
    }
  }
  return $map[$method] ?? "http://tempuri.org/IClientAPIService/$method";
}

// SOAP-виклик: $fields — масив ім'я => значення (рядки екрануються). Повертає SimpleXMLElement блоку <{Method}Result>.
function np_call($method, $fields) {
  $body = '';
  foreach ($fields as $k => $v) $body .= "<tem:$k>" . htmlspecialchars((string) $v, ENT_XML1) . "</tem:$k>";
  $xml = '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">'
       . "<soapenv:Header/><soapenv:Body><tem:$method><tem:request>$body</tem:request></tem:$method></soapenv:Body></soapenv:Envelope>";
  $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 60, 'ignore_errors' => true, 'content' => $xml,
    'header' => "Content-Type: text/xml; charset=utf-8\r\nSOAPAction: \"" . np_action($method) . "\"\r\n"]]);
  $r = @file_get_contents(NP_URL, false, $ctx);
  $GLOBALS['np_last_raw'] = (string) $r;
  if ($r === false || $r === '') throw new Exception("NovaPay $method: немає відповіді");
  $doc = @simplexml_load_string($r);
  if ($doc === false) throw new Exception("NovaPay $method: не XML: " . substr($r, 0, 200));
  $doc->registerXPathNamespace('t', 'http://tempuri.org/');
  $res = $doc->xpath("//t:{$method}Result");
  if (!$res) {
    $fault = $doc->xpath('//faultstring');
    throw new Exception("NovaPay $method: " . ($fault ? (string) $fault[0] : substr(strip_tags($r), 0, 200)));
  }
  $res = $res[0]->children('http://tempuri.org/');
  if ((string) $res->result === 'error') {
    throw new Exception("NovaPay $method: " . trim((string) $res->error->status . ' ' . (string) $res->error->title));
  }
  return $res;
}

// Дійсний JWT; за потреби — ротація refresh-токена зі збереженням нового стану одразу.
function np_jwt($login, $force = false) {
  $st = np_state_load();
  if (!$force && !empty($st['jwt']) && ($st['jwt_until'] ?? 0) > time() + 120) return $st['jwt'];
  if (empty($st['refresh_token']) || empty($st['public_certificate'])) throw new Exception('Немає refresh-токена NovaPay. Запустіть: php ~/autobeam_repo/tools/setup_api.php novapay');
  try {
    $res = np_call('UserAuthenticationJWT', ['request_ref' => 'AB-' . time(), 'refresh_token' => $st['refresh_token'],
      'login' => $login, 'public_certificate' => $st['public_certificate']]);
  } catch (Exception $x) {
    // якщо банк таки видав новий токен, але відповідь не розібралась — рятуємо його з сирого тексту
    if (preg_match('#<refresh_token>([^<]+)</refresh_token>#', $GLOBALS['np_last_raw'] ?? '', $m)) {
      $st['refresh_token'] = trim($m[1]);
      if (preg_match('#<public_certificate>([^<]+)</public_certificate>#', $GLOBALS['np_last_raw'], $c)) $st['public_certificate'] = trim(html_entity_decode($c[1]));
      unset($st['jwt'], $st['jwt_until']);
      np_state_save($st);
    }
    throw $x;
  }
  $jwt = trim((string) $res->jwt);
  $newRefresh = trim((string) $res->refresh_token);
  $newCert = trim((string) $res->public_certificate);
  if ($jwt === '' || $newRefresh === '') throw new Exception('NovaPay не повернув jwt / refresh_token');
  $until = DateTime::createFromFormat('d.m.Y H:i', trim((string) $res->expiration), new DateTimeZone('Europe/Kyiv'));
  $st['refresh_token'] = $newRefresh;
  if ($newCert !== '') $st['public_certificate'] = $newCert;
  $st['jwt'] = $jwt;
  $st['jwt_until'] = $until ? $until->getTimestamp() : time() + 600;
  $st['rotated_at'] = date('c');
  np_state_save($st);
  return $jwt;
}

// Платежі за рахунком за період (за датою проведення). Повертає масив асоц. масивів.
function np_payments($jwt, $accountId, $from, $to) {
  $res = np_call('GetPaymentsList', ['request_ref' => 'AB-' . time(), 'jwt' => $jwt, 'account_id' => $accountId,
    'date_from' => $from, 'date_to' => $to, 'date_type' => 0]);
  $GLOBALS['np_last_raw'] = (string) $res->payments;
  $x = @simplexml_load_string((string) $res->payments);
  $out = [];
  if ($x === false) return $out;
  foreach ($x->Docs as $d) {
    $p = ['Amount' => (string) $d['Amount'], 'CurrencyTag' => (string) $d['CurrencyTag']];
    foreach (['ID', 'OrgDate', 'DayDate', 'Code', 'CreditCodeIBAN', 'CreditName', 'DebitCodeIBAN', 'DebitName', 'DebitBankName',
              'Purpose', 'PaymentType', 'StatusDocumentId', 'StatusDocument', 'Created', 'Changed'] as $k) $p[$k] = trim((string) $d->$k);
    $out[] = $p;
  }
  return $out;
}

function np_rest($jwt, $accountId) {
  $res = np_call('GetAccountRest', ['request_ref' => 'AB-' . time(), 'jwt' => $jwt, 'account_id' => $accountId]);
  return (float) $res->available_balance;
}

// Ключ для «вже бачили»: ID (є лише для проведених) або комбінація полів.
function np_key($p) {
  return $p['ID'] !== '' ? 'id:' . $p['ID'] : 'k:' . md5($p['Code'] . '|' . $p['OrgDate'] . '|' . $p['Amount'] . '|' . $p['DebitCodeIBAN'] . '|' . $p['Purpose']);
}

// Надходження на наш рахунок і вже проведене (8 Conducted / 9 Advance) або без статусу.
function np_is_incoming($p, $iban) {
  if (strcasecmp($p['CreditCodeIBAN'], $iban) !== 0) return false;
  if ($p['StatusDocumentId'] !== '' && !in_array((int) $p['StatusDocumentId'], [8, 9], true)) return false;
  return (float) $p['Amount'] > 0;
}
