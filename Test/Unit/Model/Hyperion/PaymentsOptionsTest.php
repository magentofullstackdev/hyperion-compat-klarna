<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Model\Hyperion;

use Magento\Framework\App\Config\ScopeConfigInterface;
use Magento\Framework\UrlInterface;
use Magento\Quote\Api\Data\CartInterface;
use Magento\Store\Model\ScopeInterface;
use Magentofullstackdev\HyperionCheckout\Api\SkipExtensionException;
use Magentofullstackdev\HyperionCompatKlarna\Model\Hyperion\PaymentsOptions;
use PHPUnit\Framework\TestCase;

class PaymentsOptionsTest extends TestCase
{
    private const STORE_ID = 3;

    public function testReturnsWhatTheElementNeeds(): void
    {
        $url = $this->createMock(UrlInterface::class);
        $url->expects($this->once())
            ->method('getUrl')
            ->with('checkout/klarna/cookie', ['_secure' => true])
            ->willReturn('https://shop.test/checkout/klarna/cookie/');

        self::assertSame(
            [
                'session_path' => 'hyperioncompatklarna/session/index',
                'after_order_url' => 'https://shop.test/checkout/klarna/cookie/',
                'sdk_url' => 'https://x.klarnacdn.net/kp/lib/v1/api.js',
            ],
            (new PaymentsOptions($this->klarnaPayments(true), $url))->getOptions($this->quote())
        );
    }

    public function testLeavesTheEntryOutWhileKlarnaPaymentsIsOff(): void
    {
        $url = $this->createMock(UrlInterface::class);
        $url->expects($this->never())->method('getUrl');
        $provider = new PaymentsOptions($this->klarnaPayments(false), $url);

        $this->expectException(SkipExtensionException::class);
        $provider->getOptions($this->quote());
    }

    /**
     * The setting of the extension, asked for the store of the cart.
     *
     * @param bool $active
     * @return ScopeConfigInterface
     */
    private function klarnaPayments(bool $active): ScopeConfigInterface
    {
        $scopeConfig = $this->createMock(ScopeConfigInterface::class);
        $scopeConfig->expects($this->once())
            ->method('isSetFlag')
            ->with('payment/klarna_kp/active', ScopeInterface::SCOPE_STORE, self::STORE_ID)
            ->willReturn($active);

        return $scopeConfig;
    }

    /**
     * @return CartInterface
     */
    private function quote(): CartInterface
    {
        $quote = $this->createStub(CartInterface::class);
        $quote->method('getStoreId')->willReturn(self::STORE_ID);

        return $quote;
    }
}
