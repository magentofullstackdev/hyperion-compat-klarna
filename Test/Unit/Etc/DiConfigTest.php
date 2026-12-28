<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Etc;

use Magento\Checkout\Model\ConfigProviderInterface;
use Magento\Framework\App\Action\HttpPostActionInterface;
use Magento\Framework\Event\ObserverInterface;
use Magento\Quote\Api\PaymentMethodManagementInterface;
use Magentofullstackdev\HyperionCheckout\Api\ExtensionOptionsProviderInterface;
use Magentofullstackdev\HyperionCheckout\Model\Payment\RendererPool;
use Magentofullstackdev\HyperionCompatKlarna\Controller\Session\Index;
use Magentofullstackdev\HyperionCompatKlarna\Model\Hyperion\PaymentsOptions;
use Magentofullstackdev\HyperionCompatKlarna\Observer\AssignAuthorizationToken;
use Magentofullstackdev\HyperionCompatKlarna\Observer\ForgetOptionTitles;
use Magentofullstackdev\HyperionCompatKlarna\Plugin\OptionTitle;
use Magentofullstackdev\HyperionCompatKlarna\Plugin\SessionWithoutCallback;
use Magentofullstackdev\HyperionCompatKlarna\Plugin\TitleOptionsOfTheList;
use Magentofullstackdev\HyperionCore\Model\Security\RateLimiter;
use Magentofullstackdev\HyperionCore\Plugin\Framework\App\Action\RateLimitPlugin;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

/**
 * The configuration files: the renderer entry and the codes it serves, the plugins, the route
 * with its budget of requests, and the observer.
 */
class DiConfigTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../../..';
    private const GLOBAL_DI = 'etc/di.xml';
    private const FRONTEND_DI = 'etc/frontend/di.xml';
    private const WEB_API_DI = 'etc/webapi_rest/di.xml';
    private const SESSION_ENTRY_POINT = 'Klarna\Kp\Model\Initialization\Action';
    private const PAYMENT_METHOD = 'Klarna\Kp\Model\Payment\Kp';

    private const PHRASES = [
        'group_name' => 'Klarna payment details',
        'load_failed' => 'Klarna could not be loaded. Please try again or choose another payment method.',
        'not_available' => 'Klarna is not available for this order. Please choose another payment method.',
        'not_ready' => 'Klarna is still loading. Please try again in a moment.',
        'not_approved' => 'Klarna did not approve this purchase. Please choose another payment method.',
        'not_completed' => 'The Klarna purchase was not completed. Please try again.',
        'details_rejected' => 'Klarna could not use the address or contact details of this order.'
            . ' Please check them and try again.',
        'authorizing' => 'Waiting for Klarna',
    ];

    public function testRegistersOneElementForTheMethodFamily(): void
    {
        self::assertSame(
            [
                'klarna_payments' => [
                    'pattern' => 'klarna_(?!kco)[a-z0-9_]+',
                    'type' => 'element',
                    'tag' => 'compat-klarna-payments',
                    'module' => 'Magentofullstackdev_HyperionCompatKlarna::js/hyperion/payments.js',
                    'api_version' => '1',
                    'awaits_ready' => true,
                    'saves_on_selection' => false,
                    'sort_order' => '100',
                    'options_provider' => PaymentsOptions::class,
                    'phrases' => self::PHRASES,
                ],
            ],
            $this->renderers()
        );
    }

    public function testTheElementOfTheEntryIsShipped(): void
    {
        $entry = $this->renderers()['klarna_payments'];
        $file = self::MODULE_DIR . '/view/frontend/web/' . explode('::', $entry['module'])[1];

        self::assertFileExists($file);
        self::assertStringContainsString("'" . $entry['tag'] . "'", (string)file_get_contents($file));
    }

    public function testNamesAnOptionsProviderThatImplementsThePublicInterface(): void
    {
        self::assertTrue(is_subclass_of(PaymentsOptions::class, ExtensionOptionsProviderInterface::class));
    }

    public function testDeclaresEveryPhraseAsATranslatableString(): void
    {
        $phrases = $this->elements(self::FRONTEND_DI, '//item[@name="phrases"]/item');

        self::assertCount(count(self::PHRASES), $phrases);
        foreach ($phrases as $phrase) {
            self::assertSame('true', $phrase->getAttribute('translate'), $phrase->textContent);
            self::assertSame('string', $this->type($phrase), $phrase->textContent);
        }
    }

    public function testTheElementAsksOnlyForDeclaredPhrases(): void
    {
        $script = (string)file_get_contents(self::MODULE_DIR . '/view/frontend/web/js/hyperion/payments.js');
        self::assertSame(1, preg_match('/const PHRASE = Object\.freeze\(\{(.*?)\}\);/s', $script, $block));
        preg_match_all("/^\s*\w+: '((?:[^'\\\\]|\\\\.)*)',?$/m", $block[1], $matches);

        // A phrase the element asks for and the pool does not emit stays in English, silently.
        self::assertEqualsCanonicalizing(
            array_values(self::PHRASES),
            array_map('stripslashes', $matches[1])
        );
    }

    /**
     * @return array<string, array{string}>
     */
    public static function servedCodes(): array
    {
        return [
            'pay later' => ['klarna_pay_later'],
            'pay now' => ['klarna_pay_now'],
            'pay over time' => ['klarna_pay_over_time'],
            'the combined category' => ['klarna_klarna'],
            // The only Klarna code active on the store view when the page is built.
            'the configured method' => ['klarna_kp'],
            'a code with a digit' => ['klarna_in3'],
        ];
    }

    /**
     * @return array<string, array{string}>
     */
    public static function refusedCodes(): array
    {
        return [
            'Klarna Checkout' => ['klarna_kco'],
            'the bare prefix' => ['klarna_'],
            'no separator' => ['klarnax'],
            'an upper-case letter' => ['klarna_Pay_later'],
            'a hyphen' => ['klarna_pay-later'],
            'text before the prefix' => ['xklarna_pay_later'],
            'a trailing space' => ['klarna_pay_later '],
            'a trailing line break' => ["klarna_pay_later\n"],
            'an offline method' => ['checkmo'],
            'another provider' => ['mollie_methods_klarna'],
            'an empty code' => [''],
        ];
    }

    /**
     * @param string $code
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('servedCodes')]
    public function testThePatternServes(string $code): void
    {
        self::assertSame(1, $this->matchesWhole($code));
    }

    /**
     * @param string $code
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('refusedCodes')]
    public function testThePatternRefuses(string $code): void
    {
        // Zero, not false: a pattern that does not compile would refuse everything.
        self::assertSame(0, $this->matchesWhole($code));
    }

    public function testTheObserverCopiesTheTokenForTheCodesOfTheEntry(): void
    {
        self::assertSame(
            '/^' . $this->renderers()['klarna_payments']['pattern'] . '$/D',
            AssignAuthorizationToken::METHOD_PATTERN
        );
    }

    public function testHyperionAcceptsTheEntryWithoutALogLine(): void
    {
        $lines = [];
        $entry = $this->pool($this->renderers(), $lines)->getEntries()['klarna_payments'] ?? null;

        self::assertSame([], $lines);
        self::assertNotNull($entry);
        self::assertSame(RendererPool::TYPE_ELEMENT, $entry['type']);
        self::assertSame('compat-klarna-payments', $entry['tag']);
        self::assertSame((string)RendererPool::API_MAJOR, $entry['api_version']);
        self::assertTrue($entry['awaits_ready']);
        self::assertFalse($entry['saves_on_selection']);
        self::assertFalse($entry['owns_place_order']);
        self::assertSame(100, $entry['sort_order']);
        self::assertSame(PaymentsOptions::class, $entry['options_provider']);
        self::assertSame(array_values(self::PHRASES), array_values($entry['phrases']));
    }

    public function testHyperionMatchesTheSameCodes(): void
    {
        $lines = [];
        $pool = $this->pool($this->renderers(), $lines);

        foreach (self::servedCodes() as $case => [$code]) {
            self::assertTrue($pool->isSupported($code), $case);
        }
        foreach (self::refusedCodes() as $case => [$code]) {
            self::assertFalse($pool->isSupported($code), $case);
        }
    }

    /**
     * The two tests above are only worth something if the pool they build refuses a bad entry.
     */
    public function testHyperionRefusesAReservedTag(): void
    {
        $renderers = $this->renderers();
        $renderers['klarna_payments']['tag'] = 'payment-klarna';
        $lines = [];

        self::assertSame([], $this->pool($renderers, $lines)->getEntries());
        self::assertCount(1, $lines);
        self::assertStringContainsString('starts with a reserved prefix', $lines[0]);
    }

    public function testTheSamePluginsAreDeclaredInTheTwoAreasThatListThePaymentMethods(): void
    {
        $declarations = [];
        foreach ([self::FRONTEND_DI, self::WEB_API_DI] as $file) {
            foreach ($this->elements($file, '//plugin') as $plugin) {
                $target = $plugin->parentNode;
                self::assertInstanceOf(\DOMElement::class, $target);
                $declarations[$file][] = [
                    $target->getAttribute('name'),
                    $plugin->getAttribute('name'),
                    $plugin->getAttribute('type'),
                    $plugin->getAttribute('disabled'),
                ];
            }
        }

        self::assertSame(
            [
                [
                    self::SESSION_ENTRY_POINT,
                    'hyperion_compat_klarna_session_without_callback',
                    SessionWithoutCallback::class,
                    '',
                ],
                [
                    PaymentMethodManagementInterface::class,
                    'hyperion_compat_klarna_title_options_of_the_list',
                    TitleOptionsOfTheList::class,
                    '',
                ],
                [self::PAYMENT_METHOD, 'hyperion_compat_klarna_option_title', OptionTitle::class, ''],
            ],
            $declarations[self::FRONTEND_DI]
        );
        self::assertSame($declarations[self::FRONTEND_DI], $declarations[self::WEB_API_DI]);
    }

    public function testTheControllerAsksTheProviderOfTheExtension(): void
    {
        $arguments = $this->elements(
            self::FRONTEND_DI,
            sprintf('/config/type[@name="%s"]/arguments/argument', Index::class)
        );

        self::assertCount(1, $arguments);
        self::assertSame('object', $this->type($arguments[0]));
        self::assertSame('Klarna\Kp\Model\ConfigProvider\KpConfigProvider', $arguments[0]->textContent);
        // The name is the one of a constructor parameter: a renamed parameter would lose the argument.
        $types = $this->parameterTypes(Index::class);
        self::assertSame(ConfigProviderInterface::class, $types[$arguments[0]->getAttribute('name')] ?? null);
    }

    public function testThePluginGetsTheServicesOfTheExtension(): void
    {
        $arguments = $this->elements(
            self::GLOBAL_DI,
            sprintf('/config/type[@name="%s"]/arguments/argument', SessionWithoutCallback::class)
        );

        self::assertCount(1, $arguments);
        self::assertSame('klarnaServices', $arguments[0]->getAttribute('name'));
        self::assertSame(
            [
                'sessions' => 'Klarna\Kp\Model\QuoteRepository',
                'country' => 'Klarna\Base\Model\Quote\Address\Country',
            ],
            $this->value($arguments[0])
        );
        $items = $this->elements(self::GLOBAL_DI, '//argument/item');
        self::assertCount(2, $items);
        self::assertSame(['object', 'object'], array_map($this->type(...), $items));
        // The object manager builds the item of an array. For a parameter typed `object` it would pass text.
        $types = $this->parameterTypes(SessionWithoutCallback::class);
        self::assertSame('array', $types['klarnaServices'] ?? null);
    }

    public function testConfiguresNothingElse(): void
    {
        $listing = [self::SESSION_ENTRY_POINT, PaymentMethodManagementInterface::class, self::PAYMENT_METHOD];

        self::assertSame(
            [RendererPool::class, ...$listing, Index::class, RateLimitPlugin::class, RateLimiter::class],
            $this->configured(self::FRONTEND_DI)
        );
        self::assertSame($listing, $this->configured(self::WEB_API_DI));
        self::assertSame([SessionWithoutCallback::class], $this->configured(self::GLOBAL_DI));
    }

    public function testTheRouteOfTheOptionsLeadsToTheController(): void
    {
        $routes = $this->elements('etc/frontend/routes.xml', '/config/router[@id="standard"]/route');

        self::assertCount(1, $routes);
        self::assertSame('hyperioncompatklarna', $routes[0]->getAttribute('frontName'));
        self::assertSame($routes[0]->getAttribute('frontName') . '/session/index', PaymentsOptions::SESSION_PATH);
        $modules = $this->elements('etc/frontend/routes.xml', '//route/module');
        self::assertCount(1, $modules);
        self::assertSame('Magentofullstackdev_HyperionCompatKlarna', $modules[0]->getAttribute('name'));
        self::assertTrue(is_subclass_of(Index::class, HttpPostActionInterface::class));
    }

    public function testTheSessionControllerHasABudgetOfRequests(): void
    {
        $routes = $this->argument(RateLimitPlugin::class, 'routes');
        $groups = $this->argument(RateLimiter::class, 'groups');
        $route = $this->elements('etc/frontend/routes.xml', '/config/router[@id="standard"]/route')[0];
        [, $controller, $action] = explode('/', PaymentsOptions::SESSION_PATH);

        // Hyperion looks a request up by its full action name: the id of the route, not its front name.
        $actionName = $route->getAttribute('id') . '_' . $controller . '_' . $action;
        self::assertSame([$actionName], array_keys($routes));
        self::assertSame([$routes[$actionName]], array_keys($groups), 'The group has no configuration path.');
        // The names are shared with every other module: a general one could be taken twice.
        self::assertStringStartsWith('compat_klarna_', $routes[$actionName]);
        self::assertStringStartsWith('hyperion_compat_klarna/', $groups[$routes[$actionName]]);
        $limits = $this->elements('etc/config.xml', '/config/default/' . $groups[$routes[$actionName]]);
        self::assertCount(1, $limits, 'Without a default the route has no limit.');
        self::assertSame('20', $limits[0]->textContent);
    }

    public function testTheObserversAreRegisteredInEveryArea(): void
    {
        $observers = [];
        foreach ($this->elements('etc/events.xml', '/config/event/observer') as $observer) {
            $event = $observer->parentNode;
            self::assertInstanceOf(\DOMElement::class, $event);
            self::assertTrue(is_subclass_of($observer->getAttribute('instance'), ObserverInterface::class));
            $observers[$event->getAttribute('name')] = $observer->getAttribute('instance');
        }

        self::assertSame([
            'payment_method_assign_data' => AssignAuthorizationToken::class,
            // Magento dispatches it before it copies the payment, and the title of its method, to the order.
            'checkout_submit_before' => ForgetOptionTitles::class,
        ], $observers);
        // The order request runs in the web API area: a file of the frontend area would not be read there.
        self::assertFileDoesNotExist(self::MODULE_DIR . '/etc/frontend/events.xml');
    }

    /**
     * The items of an array argument in etc/frontend/di.xml.
     *
     * @param string $class
     * @param string $name
     * @return array<string, string>
     */
    private function argument(string $class, string $name): array
    {
        $arguments = $this->elements(
            self::FRONTEND_DI,
            sprintf('/config/type[@name="%s"]/arguments/argument[@name="%s"]', $class, $name)
        );
        self::assertCount(1, $arguments, $class . ' gets no argument ' . $name);
        // The object manager drops an argument the constructor does not have, without a word.
        self::assertSame('array', $this->parameterTypes($class)[$name] ?? null);

        return $this->value($arguments[0]);
    }

    /**
     * @param class-string $class
     * @return array<string, string> constructor parameter => type
     */
    private function parameterTypes(string $class): array
    {
        $types = [];
        foreach ((new \ReflectionClass($class))->getConstructor()?->getParameters() ?? [] as $parameter) {
            $types[$parameter->getName()] = (string)$parameter->getType();
        }

        return $types;
    }

    /**
     * Hyperion anchors a pattern as `^(?:pattern)$`, the end being the very end of the code.
     *
     * @param string $code
     * @return int|false
     */
    private function matchesWhole(string $code): int|false
    {
        return preg_match('/^(?:' . $this->renderers()['klarna_payments']['pattern'] . ')\z/u', $code);
    }

    /**
     * The renderer pool with its own rules, and every line it logs.
     *
     * @param array<string, array<string, mixed>> $renderers
     * @param list<string> $lines
     * @return RendererPool
     */
    private function pool(array $renderers, array &$lines): RendererPool
    {
        $logger = $this->createStub(LoggerInterface::class);
        $logger->method('log')->willReturnCallback(
            static function (mixed $level, string|\Stringable $message) use (&$lines): void {
                $lines[] = (string)$message;
            }
        );
        $pool = $this->build(RendererPool::class, $logger, ['renderers' => $renderers]);
        self::assertInstanceOf(RendererPool::class, $pool);

        return $pool;
    }

    /**
     * An object of a Hyperion class: its Hyperion collaborators are real, everything else is a stub.
     *
     * @param class-string $class
     * @param LoggerInterface $logger
     * @param array<string, mixed> $arguments
     * @return object
     */
    private function build(string $class, LoggerInterface $logger, array $arguments = []): object
    {
        $parameters = (new \ReflectionClass($class))->getConstructor()?->getParameters() ?? [];
        foreach ($parameters as $parameter) {
            $type = $parameter->getType();
            if (isset($arguments[$parameter->getName()]) || !$type instanceof \ReflectionNamedType) {
                continue;
            }
            $name = $type->getName();
            if ($name === LoggerInterface::class) {
                $arguments[$parameter->getName()] = $logger;
            } elseif (class_exists($name) && str_starts_with($name, 'Magentofullstackdev\\')) {
                $arguments[$parameter->getName()] = $this->build($name, $logger);
            } elseif (interface_exists($name) || class_exists($name)) {
                $arguments[$parameter->getName()] = $this->createStub($name);
            }
        }

        return new $class(...$arguments);
    }

    /**
     * The entries of the pool, with the values the object manager gives them.
     *
     * @return array<string, array<string, mixed>>
     */
    private function renderers(): array
    {
        $renderers = [];
        $entries = $this->elements(self::FRONTEND_DI, sprintf(
            '/config/type[@name="%s"]/arguments/argument[@name="renderers"]/item',
            RendererPool::class
        ));
        foreach ($entries as $entry) {
            $renderers[$entry->getAttribute('name')] = $this->value($entry);
        }

        return $renderers;
    }

    /**
     * @param \DOMElement $item
     * @return mixed a number stays text, as the object manager leaves it
     */
    private function value(\DOMElement $item): mixed
    {
        if ($this->type($item) === 'boolean') {
            return $item->textContent === 'true';
        }
        if ($this->type($item) !== 'array') {
            return $item->textContent;
        }
        $values = [];
        foreach ($item->childNodes as $child) {
            if ($child instanceof \DOMElement) {
                $values[$child->getAttribute('name')] = $this->value($child);
            }
        }

        return $values;
    }

    /**
     * @param \DOMElement $element
     * @return string
     */
    private function type(\DOMElement $element): string
    {
        return $element->getAttributeNS('http://www.w3.org/2001/XMLSchema-instance', 'type');
    }

    /**
     * What a di.xml configures: the names of its nodes, all of them types.
     *
     * @param string $file
     * @return list<string>
     */
    private function configured(string $file): array
    {
        $names = [];
        foreach ($this->elements($file, '/config/*') as $node) {
            self::assertSame('type', $node->nodeName);
            $names[] = $node->getAttribute('name');
        }

        return $names;
    }

    /**
     * @param string $file
     * @param string $expression
     * @return list<\DOMElement>
     */
    private function elements(string $file, string $expression): array
    {
        $document = new \DOMDocument();
        self::assertTrue($document->load(self::MODULE_DIR . '/' . $file));
        $nodes = (new \DOMXPath($document))->query($expression);
        self::assertInstanceOf(\DOMNodeList::class, $nodes);
        $elements = [];
        foreach ($nodes as $node) {
            self::assertInstanceOf(\DOMElement::class, $node);
            $elements[] = $node;
        }

        return $elements;
    }
}
