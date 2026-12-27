<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Model;

use Magento\Framework\ObjectManager\ResetAfterRequestInterface;

/**
 * What Klarna's extension answered, in this request, when it was asked for the
 * Klarna session of a cart: whether that session carries an authorization
 * callback. Written by the plugin on the extension's session entry point, read
 * by the controller that hands the client token to the checkout.
 */
class SessionState implements ResetAfterRequestInterface
{
    /** @var array<int, bool> cart id => the session has an authorization callback */
    private array $callbacks = [];

    /**
     * Remembers the answer for a cart.
     *
     * @param int $cartId
     * @param bool $hasCallback
     * @return void
     */
    public function record(int $cartId, bool $hasCallback): void
    {
        $this->callbacks[$cartId] = $hasCallback;
    }

    /**
     * True or false as recorded; null when the extension was not asked for this cart in this request.
     *
     * @param int $cartId
     * @return bool|null
     */
    public function hasCallback(int $cartId): ?bool
    {
        return $this->callbacks[$cartId] ?? null;
    }

    /**
     * @inheritDoc
     */
    public function _resetState(): void
    {
        $this->callbacks = [];
    }
}
