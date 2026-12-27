<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Observer;

use Magento\Framework\DataObject;
use Magento\Framework\Event\Observer;
use Magento\Framework\Event\ObserverInterface;
use Magento\Payment\Model\InfoInterface;
use Magento\Payment\Model\MethodInterface;
use Magento\Quote\Api\Data\PaymentInterface;

/**
 * Keeps the authorization token the order request carries in
 * `additional_data` on the payment, for every Klarna category.
 *
 * Klarna's extension reads the token from the payment's additional
 * information when it creates the Klarna order, and falls back to a copy its
 * own checkout script stores through a route of its own before the order
 * request. Its observer copies the token of the request only for two method
 * codes; the other categories (klarna_pay_later, klarna_pay_now, ...) rely on
 * that route. The Hyperion checkout sends the token with the order request
 * only, so this observer copies it for all of them.
 */
class AssignAuthorizationToken implements ObserverInterface
{
    /** The same codes as the renderer entry in etc/frontend/di.xml. */
    public const METHOD_PATTERN = '/^klarna_(?!kco)[a-z0-9_]+$/D';

    public const TOKEN_KEY = 'authorization_token';

    /**
     * @inheritDoc
     */
    public function execute(Observer $observer): void
    {
        $payment = $observer->getData('payment_model');
        $data = $observer->getData('data');
        if (!$payment instanceof InfoInterface || !$data instanceof DataObject) {
            return;
        }
        $method = $observer->getData('method');
        $code = $method instanceof MethodInterface ? (string) $method->getCode() : '';
        if (preg_match(self::METHOD_PATTERN, $code) !== 1) {
            return;
        }
        $additionalData = $data->getData(PaymentInterface::KEY_ADDITIONAL_DATA);
        $token = is_array($additionalData) ? ($additionalData[self::TOKEN_KEY] ?? null) : null;
        if (is_string($token) && $token !== '') {
            $payment->setAdditionalInformation(self::TOKEN_KEY, $token);
        }
    }
}
