<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Model;

use Magento\Framework\ObjectManager\ResetAfterRequestInterface;

/**
 * The titles of Klarna's payment options in the list of payment methods of a
 * cart.
 *
 * Klarna's extension lists one method per payment option of the Klarna session
 * and titles every one of them "Klarna Payments": its own checkout takes the
 * names from the extension's configuration instead. The Hyperion checkout
 * prints the titles of the list, where a cart with two options would show the
 * same row twice. The names are Klarna's own, read from the session record the
 * extension hands back while it builds the list, so they follow the country,
 * the language and the amount of the cart without a request of their own.
 *
 * A title belongs to a method object of such a list, not to its code: Magento
 * stores the title of the method with the payment of an order, and the
 * extension prints it after its own name later, so what is stored stays the
 * extension's.
 */
class OptionTitles implements ResetAfterRequestInterface
{
    /** The extension's method code of an option: this prefix and Klarna's identifier of the option. */
    private const METHOD_PREFIX = 'klarna_';

    /** @var array<int, array<string, string>> cart id => method code => Klarna's name of the option */
    private array $names = [];

    /** @var \WeakMap<object, string> method object in the list of a cart => title */
    private \WeakMap $titles;

    /**
     * Starts without a title.
     */
    public function __construct()
    {
        $this->titles = new \WeakMap();
    }

    /**
     * Reads the names of the options from the Klarna session record of a cart; the last record counts.
     *
     * @param int $cartId
     * @param mixed $session
     * @return void
     */
    public function readSession(int $cartId, mixed $session): void
    {
        // The record is a model with magic getters: is_callable() would accept a method that no longer exists.
        $options = is_object($session) && method_exists($session, 'getPaymentMethodInfo')
            ? $session->getPaymentMethodInfo()
            : [];
        $this->names[$cartId] = [];
        foreach (is_array($options) ? $options : [] as $option) {
            $identifier = is_array($option) ? ($option['identifier'] ?? null) : null;
            $name = is_array($option) ? ($option['name'] ?? null) : null;
            if (is_string($identifier) && $identifier !== '' && is_string($name) && trim($name) !== '') {
                $this->names[$cartId][self::METHOD_PREFIX . $identifier] = trim($name);
            }
        }
    }

    /**
     * Gives the options in the list of a cart their titles.
     *
     * @param int $cartId
     * @param array<mixed> $methods the payment methods listed for the cart
     * @return void
     */
    public function titleList(int $cartId, array $methods): void
    {
        foreach ($methods as $method) {
            if (!is_object($method) || !method_exists($method, 'getCode')) {
                continue;
            }
            // The extension keeps one object per code: the title of an earlier list must not outlive it.
            unset($this->titles[$method]);
            $name = $this->names[$cartId][(string) $method->getCode()] ?? null;
            if ($name !== null) {
                $this->titles[$method] = $this->title($name);
            }
        }
    }

    /**
     * The title a method object got in the list of a cart, null when it got none.
     *
     * @param object $method
     * @return string|null
     */
    public function titleOf(object $method): ?string
    {
        return $this->titles[$method] ?? null;
    }

    /**
     * Every method object answers with the title of the extension again.
     *
     * @return void
     */
    public function forget(): void
    {
        $this->names = [];
        $this->titles = new \WeakMap();
    }

    /**
     * @inheritDoc
     */
    public function _resetState(): void
    {
        $this->forget();
    }

    /**
     * Klarna's name of an option as the title of a row: "Pay later" alone does not say who offers it.
     *
     * @param string $name
     * @return string
     */
    private function title(string $name): string
    {
        return stripos($name, 'klarna') === false ? (string) __('Klarna: %1', $name) : $name;
    }
}
