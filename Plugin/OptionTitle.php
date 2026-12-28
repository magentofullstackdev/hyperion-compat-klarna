<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Plugin;

use Magentofullstackdev\HyperionCompatKlarna\Model\OptionTitles;

/**
 * Plugin on the payment method of Klarna's extension
 * (Klarna\Kp\Model\Payment\Kp): a method that stands in the list of a cart
 * answers with the title of its payment option, any other with the title of the
 * extension.
 */
class OptionTitle
{
    /**
     * @param OptionTitles $optionTitles
     */
    public function __construct(
        private readonly OptionTitles $optionTitles
    ) {
    }

    /**
     * The title of the option in place of the one all options share.
     *
     * @param object $subject
     * @param mixed $result
     * @return mixed
     */
    public function afterGetTitle(object $subject, mixed $result): mixed
    {
        return $this->optionTitles->titleOf($subject) ?? $result;
    }
}
