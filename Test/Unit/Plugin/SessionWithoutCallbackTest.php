<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Plugin;

use Magento\Framework\App\Config\ScopeConfigInterface;
use Magento\Framework\DataObject;
use Magento\Framework\Exception\NoSuchEntityException;
use Magento\Payment\Model\MethodInterface;
use Magento\Quote\Model\Quote;
use Magento\Store\Model\ScopeInterface;
use Magentofullstackdev\HyperionCompatKlarna\Model\OptionTitles;
use Magentofullstackdev\HyperionCompatKlarna\Model\SessionState;
use Magentofullstackdev\HyperionCompatKlarna\Plugin\SessionWithoutCallback;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

class SessionWithoutCallbackTest extends TestCase
{
    private const CART_ID = 42;
    private const STORE_ID = 3;
    private const CALLBACK_TOKEN = 'a1b2c3d4e5f6';
    private const WITHOUT_CALLBACK = ['disableAuthorizationCallback' => true];

    /** @var SessionState */
    private SessionState $state;

    /** @var OptionTitles */
    private OptionTitles $titles;

    /** @var list<array{0: string, 1: mixed}> every call that reached the extension, in order */
    private array $calls;

    /** @var list<array{level: string, message: string, context: array<mixed>}> */
    private array $logged;

    protected function setUp(): void
    {
        $this->state = new SessionState();
        $this->titles = new OptionTitles();
        $this->calls = [];
        $this->logged = [];
    }

    public function testSwitchesTheCallbackOffInAStoreWithTheHyperionCheckout(): void
    {
        $scopeConfig = $this->createMock(ScopeConfigInterface::class);
        $scopeConfig->expects($this->once())
            ->method('isSetFlag')
            ->with('hyperion_checkout/general/enabled', ScopeInterface::SCOPE_STORE, self::STORE_ID)
            ->willReturn(true);
        $session = self::session('');
        $plugin = new SessionWithoutCallback(
            $scopeConfig,
            $this->state,
            $this->titles,
            $this->logger(),
            $this->services(null)
        );

        self::assertSame(
            $session,
            $plugin->aroundSendRequest(new \stdClass(), $this->extension($session), $this->quote())
        );
        self::assertSame([['read', self::CART_ID], ['ask', self::WITHOUT_CALLBACK]], $this->calls);
    }

    public function testACartWithoutASessionIsNothingToLog(): void
    {
        $this->ask(self::session(''), $this->services(null));

        self::assertSame([['read', self::CART_ID], ['ask', self::WITHOUT_CALLBACK]], $this->calls);
        self::assertSame([], $this->logged);
        self::assertFalse($this->state->hasCallback(self::CART_ID));
    }

    public function testASessionWithACallbackIsRetiredBeforeTheExtensionIsAsked(): void
    {
        $old = self::session(self::CALLBACK_TOKEN);
        $new = self::session('');

        self::assertSame($new, $this->ask($new, $this->services($old), ['other' => 'x']));
        // The order matters, and one call: the extension drops a create that follows its own update.
        self::assertSame(
            [
                ['read', self::CART_ID],
                ['retire', $old],
                ['read', self::CART_ID],
                ['ask', ['other' => 'x'] + self::WITHOUT_CALLBACK],
            ],
            $this->calls
        );
        self::assertFalse($this->state->hasCallback(self::CART_ID));
        $this->assertOneLine('info');
    }

    /**
     * @return array<string, array{object}>
     */
    public static function sessionsToKeep(): array
    {
        return [
            'no callback' => [self::session('')],
            'no callback, as null' => [self::session(null)],
            'express checkout' => [self::session(self::CALLBACK_TOKEN, true)],
            'a record without the method' => [new \stdClass()],
            'a record that only answers magic calls' => [
                new DataObject(['auth_token_callback_token' => self::CALLBACK_TOKEN]),
            ],
        ];
    }

    /**
     * @param object $session
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('sessionsToKeep')]
    public function testAnyOtherSessionIsKept(object $session): void
    {
        self::assertSame($session, $this->ask($session, $this->services($session)));
        self::assertSame([['read', self::CART_ID], ['ask', self::WITHOUT_CALLBACK]], $this->calls);
        self::assertSame([], $this->logged);
    }

    /**
     * @return array<string, array{string, string}>
     */
    public static function countriesThatDiffer(): array
    {
        return [
            'the default country of the store, then the address' => ['US', 'IT'],
            'another address' => ['DE', 'IT'],
        ];
    }

    /**
     * Klarna's client token keeps the country its session was created for, and the texts of its form follow the
     * token: an update of the session leaves the shopper with the offer of the other country.
     *
     * @param string $ofSession
     * @param string $ofShopper
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('countriesThatDiffer')]
    public function testASessionForAnotherCountryIsRetiredBeforeTheExtensionIsAsked(
        string $ofSession,
        string $ofShopper
    ): void {
        $old = self::session('', false, ['purchase_country' => $ofSession]);
        $new = self::session('', false, ['purchase_country' => $ofShopper]);

        self::assertSame($new, $this->ask($new, $this->services($old) + $this->country($ofShopper)));
        self::assertSame(
            [
                ['read', self::CART_ID],
                ['retire', $old],
                ['read', self::CART_ID],
                ['ask', self::WITHOUT_CALLBACK],
            ],
            $this->calls
        );
        $this->assertOneLine('debug');
    }

    /**
     * @return array<string, array{object, mixed}>
     */
    public static function sessionsOfTheRightCountry(): array
    {
        $italian = ['purchase_country' => 'IT'];

        return [
            'the same country' => [self::session('', false, $italian), 'IT'],
            'the same country in other letters' => [self::session('', false, ['purchase_country' => 'it']), 'IT'],
            'no address yet' => [self::session('', false, $italian), ''],
            'no answer about the shopper' => [self::session('', false, $italian), null],
            'a session that does not say its country' => [self::session('', false, []), 'DE'],
            'a country that is no text' => [self::session('', false, ['purchase_country' => ['IT']]), 'DE'],
            'an express checkout session' => [self::session('', true, $italian), 'DE'],
            'a record without the request' => [new class {
                /**
                 * @return string
                 */
                public function getAuthTokenCallbackToken(): string
                {
                    return '';
                }
            }, 'DE'],
        ];
    }

    /**
     * @param object $session
     * @param mixed $ofShopper
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('sessionsOfTheRightCountry')]
    public function testASessionOfTheRightOrOfAnUnknownCountryIsKept(object $session, mixed $ofShopper): void
    {
        $this->ask($session, $this->services($session) + $this->country($ofShopper));

        self::assertSame([['read', self::CART_ID], ['ask', self::WITHOUT_CALLBACK]], $this->calls);
        self::assertSame([], $this->logged);
    }

    /**
     * @return array<string, array{array<string, object>}>
     */
    public static function servicesThatDoNotKnowTheCountry(): array
    {
        return [
            'no service' => [[]],
            'a service without the method' => [['country' => new \stdClass()]],
            'a service that only answers magic calls' => [['country' => new DataObject(['customer_country' => 'DE'])]],
        ];
    }

    /**
     * @param array<string, object> $country
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('servicesThatDoNotKnowTheCountry')]
    public function testWithoutTheCountryOfTheShopperTheSessionIsKept(array $country): void
    {
        $session = self::session('', false, ['purchase_country' => 'IT']);

        self::assertSame($session, $this->ask($session, $this->services($session) + $country));
        self::assertSame([['read', self::CART_ID], ['ask', self::WITHOUT_CALLBACK]], $this->calls);
        self::assertSame([], $this->logged);
    }

    public function testAFailureToReadTheCountryIsLoggedAndTheExtensionIsAsked(): void
    {
        $failure = new \RuntimeException('The address could not be read.');
        $session = self::session('', false, ['purchase_country' => 'IT']);

        self::assertSame($session, $this->ask($session, $this->services($session) + $this->country($failure)));
        self::assertSame([['read', self::CART_ID], ['ask', self::WITHOUT_CALLBACK]], $this->calls);
        $this->assertFailureLogged($failure);
    }

    public function testASessionWithACallbackIsRetiredOnceWhateverItsCountry(): void
    {
        $old = self::session(self::CALLBACK_TOKEN, false, ['purchase_country' => 'US']);

        $this->ask(self::session(''), $this->services($old) + $this->country('IT'));

        self::assertSame(['read', 'retire', 'read', 'ask'], array_column($this->calls, 0));
        $this->assertOneLine('info');
    }

    /**
     * Two requests at the same time can each create a session. The extension updates the older one as soon as the
     * newer one is retired, so both have to go.
     */
    public function testEveryActiveSessionOfAnotherCountryIsRetired(): void
    {
        $newer = self::session('', false, ['purchase_country' => 'IT']);
        $older = self::session('', false, ['purchase_country' => 'IT']);

        $this->ask(self::session(''), $this->services($newer, null, $older) + $this->country('DE'));

        self::assertSame(
            [
                ['read', self::CART_ID],
                ['retire', $newer],
                ['read', self::CART_ID],
                ['retire', $older],
                ['read', self::CART_ID],
                ['ask', self::WITHOUT_CALLBACK],
            ],
            $this->calls
        );
        self::assertSame(['debug', 'debug'], array_column($this->logged, 'level'));
    }

    public function testAnOlderActiveSessionThatFitsIsKept(): void
    {
        $newer = self::session('', false, ['purchase_country' => 'IT']);
        $older = self::session('', false, ['purchase_country' => 'DE']);

        $this->ask($older, $this->services($newer, null, $older) + $this->country('DE'));

        self::assertSame(
            [['read', self::CART_ID], ['retire', $newer], ['read', self::CART_ID], ['ask', self::WITHOUT_CALLBACK]],
            $this->calls
        );
        $this->assertOneLine('debug');
    }

    public function testTheSearchForSessionsToRetireEnds(): void
    {
        $sessions = array_fill(0, 20, self::session('', false, ['purchase_country' => 'IT']));

        $this->ask(self::session(''), $this->services(array_shift($sessions), null, ...$sessions) + $this->country('DE'));

        self::assertSame(['read' => 5, 'retire' => 5, 'ask' => 1], array_count_values(array_column($this->calls, 0)));
    }

    public function testARecordWithoutTheExpressCheckoutMarkIsRetired(): void
    {
        $old = $this->sessionWithoutExpressMark(self::CALLBACK_TOKEN);

        $this->ask(self::session(''), $this->services($old));

        self::assertContains(['retire', $old], $this->calls);
    }

    public function testLeavesAStoreWithAnotherCheckoutAlone(): void
    {
        $session = self::session(self::CALLBACK_TOKEN);

        self::assertSame($session, $this->ask($session, $this->services($session), ['other' => 'x'], false));
        self::assertSame([['ask', ['other' => 'x']]], $this->calls);
        self::assertSame([], $this->logged);
        self::assertTrue($this->state->hasCallback(self::CART_ID));
    }

    /**
     * @return array<string, array{bool, bool}>
     */
    public static function valuesOfTheCaller(): array
    {
        return [
            'callback wanted, Hyperion checkout' => [false, true],
            'callback refused, Hyperion checkout' => [true, true],
            'callback wanted, another checkout' => [false, false],
            'callback refused, another checkout' => [true, false],
        ];
    }

    /**
     * @param bool $value
     * @param bool $hyperionCheckout
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('valuesOfTheCaller')]
    public function testACallerThatChoseAValueGetsWhatItAskedFor(bool $value, bool $hyperionCheckout): void
    {
        $session = self::session(self::CALLBACK_TOKEN);
        $options = ['disableAuthorizationCallback' => $value];

        self::assertSame($session, $this->ask($session, $this->services($session), $options, $hyperionCheckout));
        self::assertSame([['ask', $options]], $this->calls);
        self::assertSame([], $this->logged);
        self::assertTrue($this->state->hasCallback(self::CART_ID));
    }

    /**
     * @return array<string, array{array<string, object>}>
     */
    public static function servicesThatCannotRetire(): array
    {
        return [
            'no service' => [[]],
            'a service without the methods' => [['sessions' => new \stdClass()]],
            'a service that only answers magic calls' => [[
                'sessions' => new class {
                    /**
                     * @param string $name
                     * @param array<mixed> $arguments
                     * @return never
                     */
                    public function __call(string $name, array $arguments): never
                    {
                        throw new \LogicException($name . ' is not a method of the service.');
                    }
                },
            ]],
            'a service that only reads' => [[
                'sessions' => new class {
                    /**
                     * @return object
                     */
                    public function getActiveByQuote(): object
                    {
                        throw new \LogicException('Read for nothing.');
                    }
                },
            ]],
            'a service that only retires' => [[
                'sessions' => new class {
                    /**
                     * @return void
                     */
                    public function markInactive(): void
                    {
                        throw new \LogicException('Retired without a look.');
                    }
                },
            ]],
        ];
    }

    /**
     * @param array<string, object> $services
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('servicesThatCannotRetire')]
    public function testWithoutTheServiceTheSessionStaysAndIsKnownToHaveACallback(array $services): void
    {
        $session = self::session(self::CALLBACK_TOKEN);

        self::assertSame($session, $this->ask($session, $services));
        self::assertSame([['ask', self::WITHOUT_CALLBACK]], $this->calls);
        self::assertSame([], $this->logged);
        self::assertTrue($this->state->hasCallback(self::CART_ID));
    }

    public function testAFailureToReadIsLoggedAndTheExtensionIsAsked(): void
    {
        $failure = new \RuntimeException('The table is locked.');
        $session = self::session('');

        self::assertSame($session, $this->ask($session, $this->services($failure)));
        self::assertSame([['read', self::CART_ID], ['ask', self::WITHOUT_CALLBACK]], $this->calls);
        $this->assertFailureLogged($failure);
        self::assertFalse($this->state->hasCallback(self::CART_ID));
    }

    /**
     * @return array<string, array{\Exception}>
     */
    public static function failuresToRetire(): array
    {
        return [
            'not saved' => [new \RuntimeException('The record could not be saved.')],
            // Only the look for a record may end this way without a line in the log.
            'no such record' => [NoSuchEntityException::singleField('payments_quote_id', '9')],
        ];
    }

    /**
     * @param \Exception $failure
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('failuresToRetire')]
    public function testAFailureToRetireIsLoggedAndTheExtensionIsAsked(\Exception $failure): void
    {
        $session = self::session(self::CALLBACK_TOKEN);

        self::assertSame($session, $this->ask($session, $this->services($session, $failure)));
        self::assertSame(
            [['read', self::CART_ID], ['retire', $session], ['ask', self::WITHOUT_CALLBACK]],
            $this->calls
        );
        $this->assertFailureLogged($failure);
        self::assertTrue($this->state->hasCallback(self::CART_ID));
    }

    public function testASessionThatStillHasACallbackIsNotAskedForAgain(): void
    {
        $new = self::session('another-token');

        self::assertSame($new, $this->ask($new, $this->services(self::session(self::CALLBACK_TOKEN))));
        self::assertSame(['read', 'retire', 'read', 'ask'], array_column($this->calls, 0));
        self::assertTrue($this->state->hasCallback(self::CART_ID));
    }

    public function testAFailureOfTheExtensionIsTheOneOfTheCaller(): void
    {
        $failure = new \RuntimeException('Klarna did not answer.');

        try {
            $this->ask($failure, $this->services(null));
            self::fail('The exception was swallowed.');
        } catch (\RuntimeException $e) {
            self::assertSame($failure, $e);
        }
        self::assertSame(['read', 'ask'], array_column($this->calls, 0));
        self::assertNull($this->state->hasCallback(self::CART_ID));
        self::assertSame([], $this->logged);
    }

    /**
     * @return array<string, array{string|null}>
     */
    public static function emptyTokens(): array
    {
        return [
            'an empty text' => [''],
            'null' => [null],
        ];
    }

    /**
     * @param string|null $token
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('emptyTokens')]
    public function testASessionWithoutACallbackIsNotedAsSuch(?string $token): void
    {
        $this->ask(self::session($token), $this->services(null));

        self::assertFalse($this->state->hasCallback(self::CART_ID));
    }

    /**
     * @return array<string, array{mixed}>
     */
    public static function recordsThatCannotTell(): array
    {
        return [
            'no record' => [null],
            'not an object' => ['x'],
            'a record without the method' => [new \stdClass()],
            // As the record of the extension would be after a rename: the call works and answers null.
            'a record that only answers magic calls' => [new DataObject()],
            'a magic getter with a value' => [
                new DataObject(['auth_token_callback_token' => self::CALLBACK_TOKEN]),
            ],
        ];
    }

    /**
     * @param mixed $record
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('recordsThatCannotTell')]
    public function testARecordThatCannotTellIsHandedBackAndNothingIsNoted(mixed $record): void
    {
        self::assertSame($record, $this->ask($record, $this->services(null)));
        self::assertNull($this->state->hasCallback(self::CART_ID));
        self::assertSame([], $this->logged);
    }

    /**
     * @return array<string, array{array<string, mixed>, bool, string|null}>
     */
    public static function callersOfTheSession(): array
    {
        return [
            'the list of the Hyperion checkout' => [[], true, 'Klarna: Pay later'],
            'a store view with another checkout' => [[], false, null],
            'a headless checkout, which chose the option itself' => [self::WITHOUT_CALLBACK, true, null],
        ];
    }

    /**
     * @param array<string, mixed> $options
     * @param bool $hyperionCheckout
     * @param string|null $title
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('callersOfTheSession')]
    public function testTheNamesOfTheOptionsAreReadForTheHyperionCheckoutOnly(
        array $options,
        bool $hyperionCheckout,
        ?string $title
    ): void {
        $session = new class {
            /**
             * @return array<int, array{identifier: string, name: string}>
             */
            public function getPaymentMethodInfo(): array
            {
                return [['identifier' => 'pay_later', 'name' => 'Pay later']];
            }
        };
        $method = $this->createStub(MethodInterface::class);
        $method->method('getCode')->willReturn('klarna_pay_later');

        self::assertSame($session, $this->ask($session, $this->services(null), $options, $hyperionCheckout));
        $this->titles->titleList(self::CART_ID, [$method]);
        self::assertSame($title, $this->titles->titleOf($method));
    }

    /**
     * Calls the plugin the way the extension's callers do.
     *
     * @param mixed $answer what the extension answers; an exception is thrown
     * @param array<string, object> $services
     * @param array<string, mixed> $options
     * @param bool $hyperionCheckout
     * @return mixed
     */
    private function ask(
        mixed $answer,
        array $services,
        array $options = [],
        bool $hyperionCheckout = true
    ): mixed {
        $scopeConfig = $this->createStub(ScopeConfigInterface::class);
        $scopeConfig->method('isSetFlag')->willReturn($hyperionCheckout);
        $plugin = new SessionWithoutCallback($scopeConfig, $this->state, $this->titles, $this->logger(), $services);

        return $plugin->aroundSendRequest(new \stdClass(), $this->extension($answer), $this->quote(), $options);
    }

    /**
     * The extension behind the plugin.
     *
     * @param mixed $answer
     * @return \Closure
     */
    private function extension(mixed $answer): \Closure
    {
        return function (Quote $quote, array $options) use ($answer): mixed {
            self::assertSame(self::CART_ID, $quote->getId());
            $this->calls[] = ['ask', $options];
            if ($answer instanceof \Throwable) {
                throw $answer;
            }

            return $answer;
        };
    }

    /**
     * The service of the extension that finds and retires the session of a cart.
     *
     * @param object|null $active the newest active record, null for none; an exception is thrown
     * @param \Throwable|null $retireFailure
     * @param object ...$older the active records before it: one is found when those after it are retired
     * @return array<string, object>
     */
    private function services(?object $active, ?\Throwable $retireFailure = null, object ...$older): array
    {
        $read = function (Quote $quote) use (&$active): object {
            $this->calls[] = ['read', $quote->getId()];
            if ($active instanceof \Throwable) {
                throw $active;
            }

            return $active ?? throw NoSuchEntityException::singleField('quote_id', (string)$quote->getId());
        };
        $retire = function (object $session) use ($retireFailure, &$active, &$older): void {
            $this->calls[] = ['retire', $session];
            if ($retireFailure !== null) {
                throw $retireFailure;
            }
            $active = array_shift($older);
        };

        return [
            'sessions' => new class ($read, $retire) {
                /**
                 * @param \Closure $read
                 * @param \Closure $retire
                 */
                public function __construct(private readonly \Closure $read, private readonly \Closure $retire)
                {
                }

                /**
                 * @param Quote $quote
                 * @return object
                 */
                public function getActiveByQuote(Quote $quote): object
                {
                    return ($this->read)($quote);
                }

                /**
                 * @param object $session
                 */
                public function markInactive(object $session): void
                {
                    ($this->retire)($session);
                }
            },
        ];
    }

    /**
     * The service of the extension that knows the country the shopper gave.
     *
     * @param mixed $answer an exception is thrown
     * @return array<string, object>
     */
    private function country(mixed $answer): array
    {
        return [
            'country' => new class ($answer) {
                /**
                 * @param mixed $answer
                 */
                public function __construct(private readonly mixed $answer)
                {
                }

                /**
                 * @param Quote $quote
                 * @return mixed
                 */
                public function getCustomerCountry(Quote $quote): mixed
                {
                    TestCase::assertSame(42, $quote->getId());
                    if ($this->answer instanceof \Throwable) {
                        throw $this->answer;
                    }

                    return $this->answer;
                }
            },
        ];
    }

    /**
     * The three methods of the extension's session record the plugin reads.
     *
     * @param string|null $callbackToken
     * @param bool $express
     * @param array<string, mixed> $request the last request the extension sent for the session
     * @return object
     */
    private static function session(?string $callbackToken, bool $express = false, array $request = []): object
    {
        return new class ($callbackToken, $express, $request) {
            /**
             * @param string|null $callbackToken
             * @param bool $express
             * @param array<string, mixed> $request
             */
            public function __construct(
                private readonly ?string $callbackToken,
                private readonly bool $express,
                private readonly array $request
            ) {
            }

            /**
             * @return array<string, mixed>
             */
            public function getRequestData(): array
            {
                return $this->request;
            }

            /**
             * @return string|null
             */
            public function getAuthTokenCallbackToken(): ?string
            {
                return $this->callbackToken;
            }

            /**
             * @return bool
             */
            public function isKecSession(): bool
            {
                return $this->express;
            }
        };
    }

    /**
     * @param string $callbackToken
     * @return object
     */
    private function sessionWithoutExpressMark(string $callbackToken): object
    {
        return new class ($callbackToken) {
            /**
             * @param string $callbackToken
             */
            public function __construct(private readonly string $callbackToken)
            {
            }

            /**
             * @return string
             */
            public function getAuthTokenCallbackToken(): string
            {
                return $this->callbackToken;
            }
        };
    }

    /**
     * @param \Throwable $failure
     */
    private function assertFailureLogged(\Throwable $failure): void
    {
        $this->assertOneLine('error');
        self::assertStringContainsString($failure->getMessage(), $this->logged[0]['message']);
        self::assertSame($failure, $this->logged[0]['context']['exception'] ?? null);
    }

    /**
     * One line, with the cart and without the token.
     *
     * @param string $level
     */
    private function assertOneLine(string $level): void
    {
        self::assertSame([$level], array_column($this->logged, 'level'));
        self::assertStringContainsString('cart ' . self::CART_ID, $this->logged[0]['message']);
        self::assertStringNotContainsString(self::CALLBACK_TOKEN, $this->logged[0]['message']);
        self::assertSame($level === 'error' ? ['exception'] : [], array_keys($this->logged[0]['context']));
    }

    /**
     * A logger that keeps every line, whatever its level.
     *
     * @return LoggerInterface
     */
    private function logger(): LoggerInterface
    {
        $logger = $this->createStub(LoggerInterface::class);
        foreach (['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'] as $level) {
            $logger->method($level)->willReturnCallback(
                function (string|\Stringable $message, array $context = []) use ($level): void {
                    $this->logged[] = ['level' => $level, 'message' => (string)$message, 'context' => $context];
                }
            );
        }

        return $logger;
    }

    /**
     * @return Quote
     */
    private function quote(): Quote
    {
        $quote = $this->createStub(Quote::class);
        $quote->method('getId')->willReturn(self::CART_ID);
        $quote->method('getStoreId')->willReturn(self::STORE_ID);

        return $quote;
    }
}
