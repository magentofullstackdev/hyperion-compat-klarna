<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Plugin;

use Magento\Quote\Api\PaymentMethodManagementInterface;
use Magentofullstackdev\HyperionCompatKlarna\Model\OptionTitles;

/**
 * Plugin on Magento's list of the payment methods of a cart: Klarna's payment
 * options in it get the names Klarna gave them. The checkout asks for the list
 * again whenever the address changes, so the titles follow the cart.
 */
class TitleOptionsOfTheList
{
    /**
     * @param OptionTitles $optionTitles
     */
    public function __construct(
        private readonly OptionTitles $optionTitles
    ) {
    }

    /**
     * Notes the titles once the list is built, which is when the extension asked for the Klarna session.
     *
     * @param PaymentMethodManagementInterface $subject
     * @param array<mixed> $result the payment methods of the cart
     * @param int|string $cartId
     * @return array<mixed>
     * @SuppressWarnings(PHPMD.UnusedFormalParameter)
     */
    public function afterGetList(PaymentMethodManagementInterface $subject, array $result, $cartId): array
    {
        $this->optionTitles->titleList((int) $cartId, $result);

        return $result;
    }
}
