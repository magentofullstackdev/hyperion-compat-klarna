<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Observer;

use Magento\Framework\DataObject;
use Magento\Framework\Event\Observer;
use Magento\Payment\Model\InfoInterface;
use Magento\Payment\Model\MethodInterface;
use Magento\Payment\Observer\AbstractDataAssignObserver;
use Magento\Quote\Api\Data\PaymentInterface;
use Magentofullstackdev\HyperionCompatKlarna\Observer\AssignAuthorizationToken;
use PHPUnit\Framework\TestCase;

class AssignAuthorizationTokenTest extends TestCase
{
    private const TOKEN = 'b4bd3423-24e3';

    /**
     * @return array<string, array{string}>
     */
    public static function klarnaCodes(): array
    {
        return [
            'pay later' => ['klarna_pay_later'],
            'pay now' => ['klarna_pay_now'],
            'the combined category' => ['klarna_klarna'],
            'the configured method' => ['klarna_kp'],
        ];
    }

    /**
     * @param string $code
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('klarnaCodes')]
    public function testCopiesTheTokenForEveryKlarnaCategory(string $code): void
    {
        $payment = $this->createMock(InfoInterface::class);
        $payment->expects($this->once())
            ->method('setAdditionalInformation')
            ->with('authorization_token', self::TOKEN);

        $this->dispatch($this->arguments($payment, $code));
    }

    /**
     * @return array<string, array{string}>
     */
    public static function otherCodes(): array
    {
        return [
            'Klarna Checkout, another product' => ['klarna_kco'],
            'no separator' => ['klarnax'],
            'the bare prefix' => ['klarna_'],
            'an offline method' => ['checkmo'],
            'text before the prefix' => ['xklarna_pay_later'],
            'a trailing line break' => ["klarna_pay_later\n"],
            'an empty code' => [''],
        ];
    }

    /**
     * @param string $code
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('otherCodes')]
    public function testLeavesEveryOtherMethodAlone(string $code): void
    {
        $this->dispatch($this->arguments($this->untouchedPayment(), $code));
    }

    /**
     * @return array<string, array{mixed}>
     */
    public static function additionalDataWithoutAToken(): array
    {
        return [
            'no additional data' => [null],
            'not an array' => ['authorization_token'],
            'no token' => [['method_title' => 'Pay later']],
            'an empty token' => [['authorization_token' => '']],
            'null' => [['authorization_token' => null]],
            'an array' => [['authorization_token' => [self::TOKEN]]],
            'a number' => [['authorization_token' => 12]],
        ];
    }

    /**
     * @param mixed $additionalData
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('additionalDataWithoutAToken')]
    public function testWritesNothingWithoutAToken(mixed $additionalData): void
    {
        $arguments = $this->arguments($this->untouchedPayment(), 'klarna_pay_later');
        $arguments[AbstractDataAssignObserver::DATA_CODE] = new DataObject(
            [PaymentInterface::KEY_ADDITIONAL_DATA => $additionalData]
        );

        $this->dispatch($arguments);
    }

    /**
     * @return array<string, array{string}>
     */
    public static function eventArguments(): array
    {
        return [
            'the method' => [AbstractDataAssignObserver::METHOD_CODE],
            'the data' => [AbstractDataAssignObserver::DATA_CODE],
        ];
    }

    /**
     * @param string $argument
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('eventArguments')]
    public function testIgnoresAnEventWithoutAnArgument(string $argument): void
    {
        $arguments = $this->arguments($this->untouchedPayment(), 'klarna_pay_later');
        unset($arguments[$argument]);

        $this->dispatch($arguments);
    }

    public function testIgnoresAnEventWithoutAPayment(): void
    {
        $data = $this->createMock(DataObject::class);
        $data->expects($this->never())->method('getData');
        $arguments = $this->arguments(null, 'klarna_pay_later');
        $arguments[AbstractDataAssignObserver::DATA_CODE] = $data;

        $this->dispatch($arguments);
    }

    /**
     * @param array<string, mixed> $arguments
     */
    private function dispatch(array $arguments): void
    {
        (new AssignAuthorizationToken())->execute(new Observer($arguments));
    }

    /**
     * The arguments core dispatches the event with, under the names its own observers read.
     *
     * @param InfoInterface|null $payment
     * @param string $code
     * @return array<string, mixed>
     */
    private function arguments(?InfoInterface $payment, string $code): array
    {
        $method = $this->createStub(MethodInterface::class);
        $method->method('getCode')->willReturn($code);

        return [
            AbstractDataAssignObserver::METHOD_CODE => $method,
            AbstractDataAssignObserver::MODEL_CODE => $payment,
            AbstractDataAssignObserver::DATA_CODE => new DataObject(
                [PaymentInterface::KEY_ADDITIONAL_DATA => ['authorization_token' => self::TOKEN]]
            ),
        ];
    }

    /**
     * @return InfoInterface
     */
    private function untouchedPayment(): InfoInterface
    {
        $payment = $this->createMock(InfoInterface::class);
        $payment->expects($this->never())->method('setAdditionalInformation');

        return $payment;
    }
}
