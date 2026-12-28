<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Model;

use Magento\Framework\DataObject;
use Magento\Framework\ObjectManager\ResetAfterRequestInterface;
use Magentofullstackdev\HyperionCompatKlarna\Model\OptionTitles;
use PHPUnit\Framework\TestCase;

class OptionTitlesTest extends TestCase
{
    private const CART_ID = 42;

    public function testTwoOptionsOfOneCartReadDifferently(): void
    {
        $payInFull = self::method('klarna_pay_now');
        $payLater = self::method('klarna_pay_later');
        $offline = self::method('checkmo');
        $titles = new OptionTitles();
        $titles->readSession(self::CART_ID, self::session([
            ['identifier' => 'pay_now', 'name' => 'Pay in full', 'asset_urls' => []],
            ['identifier' => 'pay_later', 'name' => 'Pay later', 'asset_urls' => []],
        ]));
        $titles->titleList(self::CART_ID, [$offline, $payInFull, $payLater]);

        self::assertSame('Klarna: Pay in full', $titles->titleOf($payInFull));
        self::assertSame('Klarna: Pay later', $titles->titleOf($payLater));
        self::assertNull($titles->titleOf($offline));
    }

    /**
     * @return array<string, array{string, string}>
     */
    public static function names(): array
    {
        return [
            'a name that says Klarna' => ['Pay with Klarna', 'Pay with Klarna'],
            'in another language' => ['Paga con Klarna', 'Paga con Klarna'],
            'in capital letters' => ['KLARNA Ratenkauf', 'KLARNA Ratenkauf'],
            'a name that does not' => ['Später bezahlen', 'Klarna: Später bezahlen'],
            'white space around it' => [" Pay over time\n", 'Klarna: Pay over time'],
        ];
    }

    /**
     * @param string $name
     * @param string $title
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('names')]
    public function testTheTitleSaysWhoOffersTheOption(string $name, string $title): void
    {
        self::assertSame($title, $this->titleFor([['identifier' => 'pay_later', 'name' => $name]]));
    }

    public function testTheTitlesFollowTheSessionOfTheCart(): void
    {
        // The extension keeps one method object per code, and another country gives the code another name.
        $method = self::method('klarna_pay_later');
        $titles = new OptionTitles();
        $titles->readSession(self::CART_ID, self::session([['identifier' => 'pay_later', 'name' => 'Pay later']]));
        $titles->titleList(self::CART_ID, [$method]);
        $titles->readSession(self::CART_ID, self::session([['identifier' => 'pay_later', 'name' => 'Pay with Klarna']]));
        $titles->titleList(self::CART_ID, [$method]);

        self::assertSame('Pay with Klarna', $titles->titleOf($method));
    }

    public function testATitleDoesNotOutliveItsList(): void
    {
        $method = self::method('klarna_pay_later');
        $titles = new OptionTitles();
        $titles->readSession(self::CART_ID, self::session([['identifier' => 'pay_later', 'name' => 'Pay later']]));
        $titles->titleList(self::CART_ID, [$method]);
        $titles->readSession(self::CART_ID, self::session([['identifier' => 'pay_now', 'name' => 'Pay in full']]));
        $titles->titleList(self::CART_ID, [$method]);

        self::assertNull($titles->titleOf($method));
    }

    public function testTheNamesOfAnotherCartAreNotUsed(): void
    {
        $method = self::method('klarna_pay_later');
        $titles = new OptionTitles();
        $titles->readSession(7, self::session([['identifier' => 'pay_later', 'name' => 'Pay later']]));
        $titles->titleList(self::CART_ID, [$method]);

        self::assertNull($titles->titleOf($method));
    }

    public function testAMethodOutsideOfAListKeepsTheTitleOfTheExtension(): void
    {
        $titles = new OptionTitles();
        $titles->readSession(self::CART_ID, self::session([['identifier' => 'pay_later', 'name' => 'Pay later']]));

        // The names alone title nothing: this is what an order in the making asks for.
        self::assertNull($titles->titleOf(self::method('klarna_pay_later')));
    }

    /**
     * @return array<string, array{mixed}>
     */
    public static function recordsWithoutNames(): array
    {
        return [
            'no record' => [null],
            'not an object' => ['x'],
            'a record without the method' => [new \stdClass()],
            // As the record of the extension would be after a rename: the call works and answers null.
            'a record that only answers magic calls' => [
                new DataObject(['payment_method_info' => [['identifier' => 'pay_later', 'name' => 'Pay later']]]),
            ],
            'no option' => [self::session([])],
            'null in place of the options' => [self::session(null)],
            'an option that is no array' => [self::session(['pay_later'])],
            'an option without a name' => [self::session([['identifier' => 'pay_later']])],
            'an option without an identifier' => [self::session([['name' => 'Pay later']])],
            'an empty identifier' => [self::session([['identifier' => '', 'name' => 'Pay later']])],
            'an empty name' => [self::session([['identifier' => 'pay_later', 'name' => ' ']])],
            'a name that is no text' => [self::session([['identifier' => 'pay_later', 'name' => ['x']]])],
        ];
    }

    /**
     * @param mixed $record
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('recordsWithoutNames')]
    public function testARecordWithoutANameLeavesTheTitleOfTheExtension(mixed $record): void
    {
        $method = self::method('klarna_pay_later');
        $titles = new OptionTitles();
        $titles->readSession(self::CART_ID, $record);
        $titles->titleList(self::CART_ID, [$method]);

        self::assertNull($titles->titleOf($method));
    }

    public function testAListOfSomethingElseIsLeftAlone(): void
    {
        $titles = new OptionTitles();
        $titles->readSession(self::CART_ID, self::session([['identifier' => 'pay_later', 'name' => 'Pay later']]));
        $noMethod = new \stdClass();
        $titles->titleList(self::CART_ID, ['klarna_pay_later', null, $noMethod]);

        self::assertNull($titles->titleOf($noMethod));
    }

    public function testForgetsEverythingBetweenRequests(): void
    {
        $method = self::method('klarna_pay_later');
        $titles = new OptionTitles();
        $titles->readSession(self::CART_ID, self::session([['identifier' => 'pay_later', 'name' => 'Pay later']]));
        $titles->titleList(self::CART_ID, [$method]);

        // An application server that keeps the object calls the method for this interface only.
        self::assertInstanceOf(ResetAfterRequestInterface::class, $titles);
        $titles->_resetState();

        self::assertNull($titles->titleOf($method));
        $titles->titleList(self::CART_ID, [$method]);
        self::assertNull($titles->titleOf($method));
    }

    /**
     * @param array<mixed> $options
     * @return string|null the title of "klarna_pay_later" in a list
     */
    private function titleFor(array $options): ?string
    {
        $method = self::method('klarna_pay_later');
        $titles = new OptionTitles();
        $titles->readSession(self::CART_ID, self::session($options));
        $titles->titleList(self::CART_ID, [$method]);

        return $titles->titleOf($method);
    }

    /**
     * The one method of the extension's session record that is read.
     *
     * @param array<mixed>|null $options
     * @return object
     */
    private static function session(?array $options): object
    {
        return new class ($options) {
            /**
             * @param array<mixed>|null $options
             */
            public function __construct(private readonly ?array $options)
            {
            }

            /**
             * @return array<mixed>|null
             */
            public function getPaymentMethodInfo(): ?array
            {
                return $this->options;
            }
        };
    }

    /**
     * @param string $code
     * @return object
     */
    private static function method(string $code): object
    {
        return new class ($code) {
            /**
             * @param string $code
             */
            public function __construct(private readonly string $code)
            {
            }

            /**
             * @return string
             */
            public function getCode(): string
            {
                return $this->code;
            }
        };
    }
}
