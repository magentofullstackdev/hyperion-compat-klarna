<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
// What Klarna knows about orders of a run of e2e/pw-compat-klarna.mjs, read with the store's own playground
// credentials. Runs inside php-fpm as www-data:
//   php /tmp/klarna-orders.php /var/www/html --check                  every store view that has Klarna Payments on
//                                                                      uses the playground; exit 3 otherwise
//   php /tmp/klarna-orders.php /var/www/html <klarna order id> ...    one object per order
// The last output line is a JSON object: {"playground": true} or {"orders": [{"order_id", "status", "fraud_status",
// "order_amount", "purchase_currency", "captured_amount", "merchant_reference1"}]} or {"error": "..."}.
// The credentials are read from the store's configuration and never printed.
declare(strict_types=1);
$root = $argv[1] ?? '/var/www/html';
$ids = array_values(array_filter(array_slice($argv, 2), static fn (string $arg): bool => !str_starts_with($arg, '--')));
$checkOnly = in_array('--check', $argv, true);
$say = static function (array $answer, int $code = 0): void {
    echo json_encode($answer) . "\n";
    exit($code);
};
if (!$checkOnly && $ids === []) {
    $say(['error' => 'usage: klarna-orders.php <root> --check | <root> <klarna order id> ...'], 2);
}
foreach ($ids as $id) {
    if (preg_match('/^[0-9a-f-]{20,64}$/D', $id) !== 1) {
        $say(['error' => 'not a Klarna order id'], 2);
    }
}
require $root . '/app/bootstrap.php';
$bootstrap = \Magento\Framework\App\Bootstrap::create($root, $_SERVER);
$om = $bootstrap->getObjectManager();
$om->get(\Magento\Framework\App\State::class)->setAreaCode('adminhtml');
$config = $om->get(\Magento\Framework\App\Config\ScopeConfigInterface::class);
$encryptor = $om->get(\Magento\Framework\Encryption\EncryptorInterface::class);
$storeScope = \Magento\Store\Model\ScopeInterface::SCOPE_STORE;
// Klarna's hosts per region group, as its documentation lists them.
$hosts = ['eu' => 'api.playground.klarna.com', 'us' => 'api-na.playground.klarna.com', 'ca' => 'api-na.playground.klarna.com',
    'mx' => 'api-na.playground.klarna.com', 'au' => 'api-oc.playground.klarna.com', 'nz' => 'api-oc.playground.klarna.com'];
$account = null;
foreach ($om->get(\Magento\Store\Model\StoreManagerInterface::class)->getStores() as $store) {
    if (!$config->isSetFlag('payment/klarna_kp/active', $storeScope, $store->getId())) {
        continue;
    }
    $region = strtolower(explode(',', (string) $config->getValue('klarna/api/region', $storeScope, $store->getId()))[0]);
    $group = 'klarna/api_' . $region . '/';
    if (!isset($hosts[$region]) || (string) $config->getValue($group . 'api_mode', $storeScope, $store->getId()) !== '1') {
        $say(['error' => 'store view ' . $store->getCode() . ' does not use the Klarna playground'], 3);
    }
    $account ??= [
        'host' => $hosts[$region],
        'username' => (string) $config->getValue($group . 'username_playground', $storeScope, $store->getId()),
        'password' => (string) $config->getValue($group . 'password_playground', $storeScope, $store->getId()),
    ];
}
if ($account === null) {
    $say(['error' => 'Klarna Payments is not switched on for any store view'], 3);
}
if ($checkOnly) {
    $say(['playground' => true]);
}
// Stored encrypted; a store that hands it out decrypted already keeps the value as it is.
$password = preg_match('/^\d+:\d+:/', $account['password']) === 1 ? $encryptor->decrypt($account['password']) : $account['password'];
$orders = [];
foreach ($ids as $id) {
    $curl = curl_init('https://' . $account['host'] . '/ordermanagement/v1/orders/' . rawurlencode($id));
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_HTTPAUTH => CURLAUTH_BASIC,
        CURLOPT_USERPWD => $account['username'] . ':' . $password,
        CURLOPT_HTTPHEADER => ['Accept: application/json'],
    ]);
    $body = curl_exec($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    $data = is_string($body) ? json_decode($body, true) : null;
    if ($status !== 200 || !is_array($data)) {
        $say(['error' => 'Klarna answered HTTP ' . $status . ' for order ' . $id], 4);
    }
    $orders[] = array_intersect_key($data, array_flip(['order_id', 'status', 'fraud_status', 'order_amount',
        'purchase_currency', 'captured_amount', 'merchant_reference1']));
}
$say(['orders' => $orders]);
