<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Controller\Session;

use Magento\Checkout\Model\ConfigProviderInterface;
use Magento\Checkout\Model\Session as CheckoutSession;
use Magento\Framework\App\Request\Http as HttpRequest;
use Magento\Framework\App\Response\Http as HttpResponse;
use Magento\Framework\Controller\Result\Json;
use Magento\Framework\Controller\Result\JsonFactory;
use Magento\Framework\Data\Form\FormKey;
use Magento\Framework\Data\Form\FormKey\Validator as FormKeyValidator;
use Magento\Framework\Phrase;
use Magento\Framework\Serialize\Serializer\Json as JsonSerializer;
use Magento\Framework\Translate\InlineInterface;
use Magento\Quote\Model\Quote;
use Magentofullstackdev\HyperionCompatKlarna\Controller\Session\Index;
use Magentofullstackdev\HyperionCompatKlarna\Model\SessionState;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

/**
 * The answers of the session route.
 *
 * Every request of this class goes through answer(), which also asserts what holds for all of
 * them: the answer is not cacheable, the form key is the only thing read from the request, and
 * the client token is in no log line.
 */
class IndexTest extends TestCase
{
    private const FORM_KEY = 'aB3dE6gH9jK2mN5p';
    private const CART_ID = 42;
    private const TOKEN = 'eyJhbGciOiJub25lIn0.client-token';

    /** @var SessionState */
    private SessionState $state;

    /** @var int */
    private int $status;

    /** @var list<array{level: string, message: string, context: array<mixed>}> */
    private array $logged;

    protected function setUp(): void
    {
        $this->state = new SessionState();
        $this->status = 200;
        $this->logged = [];
    }

    /**
     * @return array<string, array{array<string, string>}>
     */
    public static function badFormKeys(): array
    {
        return [
            'missing' => [[]],
            'empty' => [['form_key' => '']],
            'of another session' => [['form_key' => 'zZ3dE6gH9jK2mN5p']],
        ];
    }

    /**
     * @param array<string, string> $parameters
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('badFormKeys')]
    public function testABadFormKeyIsRefusedBeforeTheCartAndTheExtensionAreAsked(array $parameters): void
    {
        $session = $this->createMock(CheckoutSession::class);
        $session->expects($this->never())->method('getQuote');

        $answer = $this->answer($session, $this->untouchedProvider(), $parameters);

        self::assertSame(403, $this->status);
        self::assertSame(['message'], array_keys($answer));
        self::assertSame([], $this->logged);
    }

    public function testTheCartIsTheOneOfTheCheckoutSessionWhateverTheRequestSays(): void
    {
        $session = $this->createMock(CheckoutSession::class);
        $session->expects($this->once())->method('getQuote')->willReturn($this->quote());

        // answer() asserts that none of these is read.
        $answer = $this->answer(
            $session,
            $this->provider($this->klarnaConfig()),
            ['form_key' => self::FORM_KEY, 'cart_id' => '7', 'cartId' => '7', 'quote_id' => '7']
        );

        self::assertSame(200, $this->status);
        self::assertSame(self::TOKEN, $answer['client_token']);
    }

    /**
     * @return array<string, array{int|null, bool, bool}>
     */
    public static function unusableCarts(): array
    {
        return [
            'no cart' => [null, true, true],
            'an inactive cart' => [self::CART_ID, false, true],
            'an empty cart' => [self::CART_ID, true, false],
        ];
    }

    /**
     * @param int|null $cartId
     * @param bool $active
     * @param bool $hasItems
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('unusableCarts')]
    public function testWithoutAUsableCartTheExtensionIsNotAsked(?int $cartId, bool $active, bool $hasItems): void
    {
        $answer = $this->answer(
            $this->session($this->quote($cartId, $active, $hasItems)),
            $this->untouchedProvider()
        );

        self::assertSame($this->refusal('no_cart'), $answer);
        self::assertSame(200, $this->status);
        self::assertSame([], $this->logged);
    }

    public function testAnswersTheTokenWithTheCategoryOfTheSession(): void
    {
        $answer = $this->answer($this->session($this->quote()), $this->provider($this->klarnaConfig()));

        self::assertSame(
            [
                'client_token' => self::TOKEN,
                'categories' => [
                    [
                        'code' => 'klarna_pay_later',
                        'identifier' => 'pay_later',
                        'title' => 'Pay later',
                        'logo' => 'https://x.klarnacdn.net/pay-later.svg',
                    ],
                ],
                'business' => false,
                'callback_enabled' => false,
            ],
            $answer
        );
        self::assertSame(200, $this->status);
        self::assertSame([], $this->logged);
    }

    public function testListsEveryCategoryAndNoOtherCode(): void
    {
        $config = $this->klarnaConfig([
            'available_methods' => [
                ['type' => 'klarna_kp', 'component' => 'x'],
                ['type' => 'klarna_pay_now', 'component' => 'x'],
                ['type' => 'checkmo', 'component' => 'x'],
                ['component' => 'x'],
                'klarna_pay_over_time',
                ['type' => 'klarna_klarna', 'component' => 'x'],
            ],
            'klarna_kp' => ['title' => 'Klarna Payments', 'logo' => 'x'],
            'klarna_pay_now' => ['title' => 'Pay now', 'logo' => 'https://x.klarnacdn.net/pay-now.svg'],
        ]);

        $answer = $this->answer($this->session($this->quote()), $this->provider($config));

        self::assertSame(
            [
                [
                    'code' => 'klarna_pay_now',
                    'identifier' => 'pay_now',
                    'title' => 'Pay now',
                    'logo' => 'https://x.klarnacdn.net/pay-now.svg',
                ],
                // The configuration has no block for this one.
                ['code' => 'klarna_klarna', 'identifier' => 'klarna', 'title' => '', 'logo' => ''],
            ],
            $answer['categories']
        );
    }

    public function testAMissingTitleOrLogoIsAnEmptyString(): void
    {
        $config = $this->klarnaConfig([
            'available_methods' => [['type' => 'klarna_pay_now'], ['type' => 'klarna_pay_later']],
            'klarna_pay_now' => ['title' => 'Pay now'],
            'klarna_pay_later' => ['title' => null, 'logo' => 'https://x.klarnacdn.net/pay-later.svg'],
        ]);

        $categories = $this->answer($this->session($this->quote()), $this->provider($config))['categories'];

        self::assertSame(['Pay now', ''], array_column($categories, 'title'));
        self::assertSame(['', 'https://x.klarnacdn.net/pay-later.svg'], array_column($categories, 'logo'));
    }

    /**
     * @return array<string, array{array<string, mixed>, bool}>
     */
    public static function businessSettings(): array
    {
        return [
            'on' => [['b2b_enabled' => true], true],
            'on, as text' => [['b2b_enabled' => '1'], true],
            'off' => [['b2b_enabled' => false], false],
            'absent' => [['b2b_enabled' => null], false],
        ];
    }

    /**
     * @param array<string, mixed> $values
     * @param bool $expected
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('businessSettings')]
    public function testBusinessFollowsTheSettingOfTheExtension(array $values, bool $expected): void
    {
        $answer = $this->answer($this->session($this->quote()), $this->provider($this->klarnaConfig($values)));

        self::assertSame($expected, $answer['business']);
    }

    /**
     * @return array<string, array{array<string, mixed>, bool|null, string}>
     */
    public static function answersWithoutAToken(): array
    {
        $cases = [];
        $values = [
            'not successful' => ['success' => 0],
            'no token' => ['client_token' => null],
            'an empty token' => ['client_token' => ''],
            'neither' => ['success' => 0, 'client_token' => null],
        ];
        foreach ($values as $name => $config) {
            $cases[$name . ', no session asked for'] = [$config, null, 'refused'];
            $cases[$name . ', session without a callback'] = [$config, false, 'not_available'];
            $cases[$name . ', session with a callback'] = [$config, true, 'not_available'];
        }

        return $cases;
    }

    /**
     * @param array<string, mixed> $values
     * @param bool|null $hasCallback
     * @param string $reason
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('answersWithoutAToken')]
    public function testTellsARefusalFromAMissAndKeepsTheMessageOfTheExtensionInTheLog(
        array $values,
        ?bool $hasCallback,
        string $reason
    ): void {
        $message = new Phrase('Klarna Payments will not show up. Reason: the currency is not allowed');
        $config = $this->klarnaConfig($values + ['message' => $message]);

        $answer = $this->answer($this->session($this->quote()), $this->provider($config, $hasCallback));

        self::assertSame($this->refusal($reason), $answer);
        self::assertStringNotContainsString('will not show up', (string)json_encode($answer));
        self::assertSame(['info'], array_column($this->logged, 'level'));
        self::assertStringContainsString((string)$message, $this->logged[0]['message']);
        self::assertStringContainsString('cart ' . self::CART_ID, $this->logged[0]['message']);
    }

    public function testTheSessionOfAnotherCartDoesNotMakeARefusalAMiss(): void
    {
        $this->state->record(self::CART_ID + 1, false);

        $answer = $this->answer(
            $this->session($this->quote()),
            $this->provider($this->klarnaConfig(['success' => 0, 'client_token' => null]), null)
        );

        self::assertSame($this->refusal('refused'), $answer);
    }

    public function testAConfigurationWithoutKlarnaIsARefusal(): void
    {
        $answer = $this->answer($this->session($this->quote()), $this->provider(null, null));

        self::assertSame($this->refusal('refused'), $answer);
        self::assertSame(['info'], array_column($this->logged, 'level'));
    }

    /**
     * @return array<string, array{array<string, mixed>, bool|null}>
     */
    public static function expressSessions(): array
    {
        return [
            'with a token' => [[], false],
            'with a token and a callback' => [[], true],
            'without a token, as the one step flow stores it' => [['client_token' => null], false],
            'without a token, in a state nobody can tell' => [['client_token' => null], null],
        ];
    }

    /**
     * @param array<string, mixed> $values
     * @param bool|null $hasCallback
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('expressSessions')]
    public function testAnExpressCheckoutSessionIsNotHandedOut(array $values, ?bool $hasCallback): void
    {
        $config = $this->klarnaConfig($values + ['is_kec_session' => true]);

        $answer = $this->answer($this->session($this->quote()), $this->provider($config, $hasCallback));

        self::assertSame($this->refusal('express_session'), $answer);
        self::assertSame(['warning'], array_column($this->logged, 'level'));
    }

    /**
     * @return array<string, array{bool|null, string}>
     */
    public static function callbackStates(): array
    {
        return [
            'a callback is registered' => [true, 'it could not be replaced'],
            'nobody can tell' => [null, 'cannot tell whether'],
        ];
    }

    /**
     * @param bool|null $hasCallback
     * @param string $explanation
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('callbackStates')]
    public function testOnlyASessionKnownToHaveNoCallbackIsHandedOut(?bool $hasCallback, string $explanation): void
    {
        $answer = $this->answer(
            $this->session($this->quote()),
            $this->provider($this->klarnaConfig(), $hasCallback)
        );

        self::assertSame($this->refusal('callback', true), $answer);
        self::assertSame(['warning'], array_column($this->logged, 'level'));
        self::assertStringContainsString($explanation, $this->logged[0]['message']);
    }

    public function testTheCallbackStateOfAnotherCartDoesNotCount(): void
    {
        $this->state->record(self::CART_ID + 1, false);

        $answer = $this->answer($this->session($this->quote()), $this->provider($this->klarnaConfig(), null));

        self::assertSame($this->refusal('callback', true), $answer);
    }

    public function testAFailureOfTheExtensionIsLoggedAndAnswered(): void
    {
        $failure = new \RuntimeException('Klarna did not answer.');
        $provider = $this->createStub(ConfigProviderInterface::class);
        $provider->method('getConfig')->willThrowException($failure);

        $answer = $this->answer($this->session($this->quote()), $provider);

        $this->assertFailure($failure, $answer);
    }

    public function testAFailureOfTheCheckoutSessionIsLoggedAndAnswered(): void
    {
        $failure = new \LogicException('The cart could not be loaded.');
        $session = $this->createStub(CheckoutSession::class);
        $session->method('getQuote')->willThrowException($failure);

        $answer = $this->answer($session, $this->untouchedProvider());

        $this->assertFailure($failure, $answer);
    }

    /**
     * @param \Throwable $failure
     * @param array<string, mixed> $answer
     */
    private function assertFailure(\Throwable $failure, array $answer): void
    {
        self::assertSame($this->refusal('error'), $answer);
        self::assertStringNotContainsString($failure->getMessage(), (string)json_encode($answer));
        self::assertSame(['error'], array_column($this->logged, 'level'));
        self::assertSame($failure, $this->logged[0]['context']['exception'] ?? null);
    }

    /**
     * The answer of the route, decoded; its status and the log lines are in the properties.
     *
     * @param CheckoutSession $session
     * @param ConfigProviderInterface $provider
     * @param array<string, string> $parameters
     * @return array<string, mixed>
     */
    private function answer(
        CheckoutSession $session,
        ConfigProviderInterface $provider,
        array $parameters = ['form_key' => self::FORM_KEY]
    ): array {
        $read = [];
        $request = $this->createMock(HttpRequest::class);
        $request->expects($this->atLeastOnce())->method('getParam')->willReturnCallback(
            static function (string $name, mixed $default = null) use ($parameters, &$read): mixed {
                $read[] = $name;

                return $parameters[$name] ?? $default;
            }
        );
        $otherReaders = [
            'getParams', 'getUserParam', 'getUserParams', 'getContent', 'getPost', 'getPostValue', 'getQuery',
            'getQueryValue', 'getCookie',
        ];
        foreach ($otherReaders as $method) {
            $request->expects($this->never())->method($method);
        }
        $formKey = $this->createStub(FormKey::class);
        $formKey->method('getFormKey')->willReturn(self::FORM_KEY);
        $jsonFactory = $this->createStub(JsonFactory::class);
        $jsonFactory->method('create')->willReturn(
            new Json($this->createStub(InlineInterface::class), new JsonSerializer())
        );

        $controller = new Index(
            $session,
            $provider,
            $this->state,
            new FormKeyValidator($formKey),
            $request,
            $jsonFactory,
            $this->logger()
        );
        $body = $this->send($controller, $headers);

        self::assertSame(['form_key'], array_values(array_unique($read)));
        self::assertSame('no-store, private', $headers['Cache-Control'] ?? null);
        foreach ($this->logged as $line) {
            self::assertStringNotContainsString(self::TOKEN, $line['message']);
            self::assertStringNotContainsString(self::TOKEN, (string)json_encode($line['context']));
        }

        return json_decode($body, true, 512, JSON_THROW_ON_ERROR);
    }

    /**
     * Runs the controller and renders its result the way the front controller does.
     *
     * @param Index $controller
     * @param array<string, string>|null $headers the headers sent
     * @return string the body
     */
    private function send(Index $controller, ?array &$headers): string
    {
        $headers = [];
        $body = '';
        $response = $this->createStub(HttpResponse::class);
        $response->method('setHttpResponseCode')->willReturnCallback(
            function (int $code) use ($response): HttpResponse {
                $this->status = $code;

                return $response;
            }
        );
        $response->method('setHeader')->willReturnCallback(
            static function (string $name, string $value) use ($response, &$headers): HttpResponse {
                $headers[$name] = $value;

                return $response;
            }
        );
        $response->method('setBody')->willReturnCallback(
            static function (string $value) use ($response, &$body): HttpResponse {
                $body = $value;

                return $response;
            }
        );
        $controller->execute()->renderResult($response);

        return $body;
    }

    /**
     * A logger that keeps every line, whatever its level.
     *
     * @return LoggerInterface
     */
    private function logger(): LoggerInterface
    {
        $logger = $this->createStub(LoggerInterface::class);
        $levels = ['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'];
        foreach ($levels as $level) {
            $logger->method($level)->willReturnCallback(
                function (string|\Stringable $message, array $context = []) use ($level): void {
                    $this->logged[] = ['level' => $level, 'message' => (string)$message, 'context' => $context];
                }
            );
        }
        $logger->method('log')->willReturnCallback(
            function (mixed $level, string|\Stringable $message, array $context = []): void {
                $this->logged[] = ['level' => (string)$level, 'message' => (string)$message, 'context' => $context];
            }
        );

        return $logger;
    }

    /**
     * The answer without a token.
     *
     * @param string $reason
     * @param bool $callbackEnabled
     * @return array<string, mixed>
     */
    private function refusal(string $reason, bool $callbackEnabled = false): array
    {
        return [
            'client_token' => null,
            'categories' => [],
            'business' => false,
            'callback_enabled' => $callbackEnabled,
            'reason' => $reason,
        ];
    }

    /**
     * @param Quote $quote
     * @return CheckoutSession
     */
    private function session(Quote $quote): CheckoutSession
    {
        $session = $this->createStub(CheckoutSession::class);
        $session->method('getQuote')->willReturn($quote);

        return $session;
    }

    /**
     * @param int|null $id
     * @param bool $active
     * @param bool $hasItems
     * @return Quote
     */
    private function quote(?int $id = self::CART_ID, bool $active = true, bool $hasItems = true): Quote
    {
        $quote = $this->createStub(Quote::class);
        $quote->method('getId')->willReturn($id);
        $quote->method('getIsActive')->willReturn($active);
        $quote->method('hasItems')->willReturn($hasItems);

        return $quote;
    }

    /**
     * The provider of the extension: the callback state is noted while it answers, null for not at all.
     *
     * @param array<string, mixed>|null $klarnaConfig
     * @param bool|null $hasCallback
     * @return ConfigProviderInterface
     */
    private function provider(?array $klarnaConfig, ?bool $hasCallback = false): ConfigProviderInterface
    {
        $provider = $this->createMock(ConfigProviderInterface::class);
        $provider->expects($this->once())->method('getConfig')->willReturnCallback(
            function () use ($klarnaConfig, $hasCallback): array {
                if ($hasCallback !== null) {
                    $this->state->record(self::CART_ID, $hasCallback);
                }

                return $klarnaConfig === null ? [] : ['payment' => ['klarna_kp' => $klarnaConfig]];
            }
        );

        return $provider;
    }

    /**
     * @return ConfigProviderInterface
     */
    private function untouchedProvider(): ConfigProviderInterface
    {
        $provider = $this->createMock(ConfigProviderInterface::class);
        $provider->expects($this->never())->method('getConfig');

        return $provider;
    }

    /**
     * What the extension puts under payment.klarna_kp for a session with one category.
     *
     * @param array<string, mixed> $values values that replace the usual ones
     * @return array<string, mixed>
     */
    private function klarnaConfig(array $values = []): array
    {
        return array_replace(
            [
                'client_token' => self::TOKEN,
                'message' => null,
                'success' => 1,
                'enabled' => true,
                'b2b_enabled' => false,
                'is_kec_session' => false,
                'available_methods' => [['type' => 'klarna_pay_later', 'component' => 'x']],
                'klarna_pay_later' => [
                    'title' => 'Pay later',
                    'logo' => 'https://x.klarnacdn.net/pay-later.svg',
                ],
            ],
            $values
        );
    }
}
