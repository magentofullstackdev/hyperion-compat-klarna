<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Plugin;

use Magento\Framework\Event\Observer;
use Magento\Payment\Model\MethodInterface;
use Magento\Quote\Api\PaymentMethodManagementInterface;
use Magentofullstackdev\HyperionCompatKlarna\Model\OptionTitles;
use Magentofullstackdev\HyperionCompatKlarna\Observer\ForgetOptionTitles;
use Magentofullstackdev\HyperionCompatKlarna\Plugin\OptionTitle;
use Magentofullstackdev\HyperionCompatKlarna\Plugin\TitleOptionsOfTheList;
use PHPUnit\Framework\TestCase;

/**
 * The two plugins together: the list of a cart is built, then the title of each method is asked for. An order
 * that follows in the same request ends it.
 */
class OptionTitlePluginsTest extends TestCase
{
    private const CART_ID = 42;
    private const TITLE_OF_THE_EXTENSION = 'Klarna Payments';

    /** @var OptionTitles */
    private OptionTitles $titles;

    protected function setUp(): void
    {
        $this->titles = new OptionTitles();
        $this->titles->readSession(self::CART_ID, new class {
            /**
             * @return array<int, array{identifier: string, name: string}>
             */
            public function getPaymentMethodInfo(): array
            {
                return [['identifier' => 'pay_later', 'name' => 'Pay later']];
            }
        });
    }

    /**
     * @return array<string, array{int|string}>
     */
    public static function cartIds(): array
    {
        return [
            'a number' => [self::CART_ID],
            'text, as the route of the web API passes it' => [(string)self::CART_ID],
        ];
    }

    /**
     * @param int|string $cartId
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('cartIds')]
    public function testAMethodInTheListOfACartAnswersWithTheNameOfItsOption(int|string $cartId): void
    {
        $option = $this->method('klarna_pay_later');
        $offline = $this->method('checkmo');
        $list = [$offline, $option];

        self::assertSame($list, $this->listed($list, $cartId));
        self::assertSame('Klarna: Pay later', $this->title($option));
        self::assertSame(self::TITLE_OF_THE_EXTENSION, $this->title($offline));
    }

    public function testAMethodOfAnOrderAnswersWithTheTitleOfTheExtension(): void
    {
        // Listing the methods of the store view, without a cart, creates the same objects and passes no list.
        self::assertSame(self::TITLE_OF_THE_EXTENSION, $this->title($this->method('klarna_pay_later')));
    }

    public function testAnOrderPlacedAfterTheListStoresTheTitleOfTheExtension(): void
    {
        // The extension keeps one object per code: the order asks the one that stood in the list.
        $option = $this->method('klarna_pay_later');
        $this->listed([$option], self::CART_ID);
        (new ForgetOptionTitles($this->titles))->execute(new Observer());

        self::assertSame(self::TITLE_OF_THE_EXTENSION, $this->title($option));
    }

    public function testTheListOfAnotherCartIsNotTitled(): void
    {
        $option = $this->method('klarna_pay_later');
        $this->listed([$option], 7);

        self::assertSame(self::TITLE_OF_THE_EXTENSION, $this->title($option));
    }

    /**
     * @param array<mixed> $list
     * @param int|string $cartId
     * @return array<mixed>
     */
    private function listed(array $list, int|string $cartId): array
    {
        $management = $this->createStub(PaymentMethodManagementInterface::class);

        return (new TitleOptionsOfTheList($this->titles))->afterGetList($management, $list, $cartId);
    }

    /**
     * What a consumer reads after the plugin ran on the title of the extension.
     *
     * @param object $method
     * @return mixed
     */
    private function title(object $method): mixed
    {
        return (new OptionTitle($this->titles))->afterGetTitle($method, self::TITLE_OF_THE_EXTENSION);
    }

    /**
     * @param string $code
     * @return MethodInterface
     */
    private function method(string $code): MethodInterface
    {
        $method = $this->createStub(MethodInterface::class);
        $method->method('getCode')->willReturn($code);

        return $method;
    }
}
