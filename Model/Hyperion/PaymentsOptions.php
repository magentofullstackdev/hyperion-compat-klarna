<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Model\Hyperion;

use Magento\Framework\App\Config\ScopeConfigInterface;
use Magento\Framework\UrlInterface;
use Magento\Quote\Api\Data\CartInterface;
use Magento\Store\Model\ScopeInterface;
use Magentofullstackdev\HyperionCheckout\Api\ExtensionOptionsProviderInterface;
use Magentofullstackdev\HyperionCheckout\Api\SkipExtensionException;

/**
 * Options of the Klarna Payments element: where it asks for the client token
 * and where the shopper continues once the order exists. Nothing secret: the
 * options are printed into the checkout page.
 *
 * While Klarna Payments is switched off for the store view the entry is left
 * out. Whether a cart is offered Klarna at all (country, currency, amount) is
 * decided by Klarna's extension when it lists the payment methods: a cart it
 * refuses gets no Klarna method code, so no row.
 */
class PaymentsOptions implements ExtensionOptionsProviderInterface
{
    public const PATH_ACTIVE = 'payment/klarna_kp/active';

    /** The controller of this module that hands out the client token. */
    public const SESSION_PATH = 'hyperioncompatklarna/session/index';

    /** The route of Klarna's extension that sends the shopper on after the order. */
    public const AFTER_ORDER_ROUTE = 'checkout/klarna/cookie';

    /** Klarna Payments' JavaScript library, as Klarna's extension loads it. */
    public const SDK_URL = 'https://x.klarnacdn.net/kp/lib/v1/api.js';

    /**
     * @param ScopeConfigInterface $scopeConfig
     * @param UrlInterface $url
     */
    public function __construct(
        private readonly ScopeConfigInterface $scopeConfig,
        private readonly UrlInterface $url
    ) {
    }

    /**
     * @inheritDoc
     */
    public function getOptions(CartInterface $quote): array
    {
        if (!$this->scopeConfig->isSetFlag(self::PATH_ACTIVE, ScopeInterface::SCOPE_STORE, $quote->getStoreId())) {
            throw new SkipExtensionException();
        }

        return [
            'session_path' => self::SESSION_PATH,
            'after_order_url' => $this->url->getUrl(self::AFTER_ORDER_ROUTE, ['_secure' => true]),
            'sdk_url' => self::SDK_URL,
        ];
    }
}
