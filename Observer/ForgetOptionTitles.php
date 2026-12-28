<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Observer;

use Magento\Framework\Event\Observer;
use Magento\Framework\Event\ObserverInterface;
use Magentofullstackdev\HyperionCompatKlarna\Model\OptionTitles;

/**
 * Before an order is written, ends the titles the payment options got for the
 * list of the checkout: Magento copies the title of the method to the payment
 * of the order, and the extension keeps one object per method. An extension
 * that lists the methods of the cart earlier in the order request would
 * otherwise put the title of the row on the order.
 */
class ForgetOptionTitles implements ObserverInterface
{
    /**
     * @param OptionTitles $optionTitles
     */
    public function __construct(
        private readonly OptionTitles $optionTitles
    ) {
    }

    /**
     * @inheritDoc
     */
    public function execute(Observer $observer): void
    {
        $this->optionTitles->forget();
    }
}
