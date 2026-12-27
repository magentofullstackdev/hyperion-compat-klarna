<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Controller\Session;

use PHPUnit\Framework\TestCase;

/**
 * The session route and the element agree on the names in the answer.
 *
 * Both sides are read as text: a key renamed on one side only would leave the element without
 * its value, and no error would say so.
 */
class WireFormatTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../../../..';

    private const ANSWER = ['client_token', 'categories', 'business', 'callback_enabled'];
    private const CATEGORY = ['code', 'identifier', 'title', 'logo'];

    public function testTheControllerWritesTheDocumentedKeys(): void
    {
        self::assertSame(
            [['message'], self::ANSWER, [...self::ANSWER, 'reason']],
            array_map($this->keys(...), $this->found('/->setData\(\[(.*?)\]\);/s', $this->controller()))
        );
        self::assertSame(
            [self::CATEGORY],
            array_map($this->keys(...), $this->found('/\$categories\[\] = \[(.*?)\];/s', $this->controller()))
        );
    }

    public function testTheElementReadsNoOtherKeyOfTheAnswer(): void
    {
        $read = $this->found('/\bsession\??\.(\w+)/', $this->element());

        // Not callback_enabled: the element decides by the token and the reason.
        self::assertEqualsCanonicalizing(['client_token', 'reason', 'categories', 'business'], $read);
        self::assertSame([], array_diff($read, [...self::ANSWER, 'reason']));
    }

    public function testTheElementReadsNoOtherKeyOfACategory(): void
    {
        $read = array_values(array_unique([
            ...$this->found('/session\.categories\.find\(\(entry\) => entry\??\.(\w+)/', $this->element()),
            ...$this->found('/\bcategory\??\.(\w+)/', $this->element()),
        ]));

        // Not identifier: the element takes the category from the method code.
        self::assertEqualsCanonicalizing(['code', 'title', 'logo'], $read);
        self::assertSame([], array_diff($read, self::CATEGORY));
    }

    public function testEveryFinalReasonOfTheElementIsOneTheControllerAnswers(): void
    {
        $lists = $this->found('/const FINAL_REASONS = \[([^\]]*)\];/', $this->element());
        self::assertCount(1, $lists);
        $final = $this->found("/'(\w+)'/", $lists[0]);
        $calls = $this->found('/->unavailable\(\$result, (.*?)\);/', $this->controller());
        $answered = $this->found("/'(\w+)'/", implode(' ', $calls));

        self::assertNotEmpty($final);
        self::assertSame([], array_values(array_diff($final, $answered)), 'The controller never answers it.');
        // The ones that may pass: the element has to ask again for them.
        self::assertEqualsCanonicalizing(
            ['no_cart', 'not_available', 'error'],
            array_values(array_diff($answered, $final))
        );
    }

    /**
     * The keys of the array literal, in order.
     *
     * @param string $literal
     * @return list<string>
     */
    private function keys(string $literal): array
    {
        return $this->found("/'(\w+)' =>/", $literal);
    }

    /**
     * What the group of the expression matches, each value once.
     *
     * @param string $expression
     * @param string $text
     * @return list<string>
     */
    private function found(string $expression, string $text): array
    {
        preg_match_all($expression, $text, $matches);

        return array_values(array_unique($matches[1]));
    }

    /**
     * @return string
     */
    private function controller(): string
    {
        return $this->source('Controller/Session/Index.php');
    }

    /**
     * @return string
     */
    private function element(): string
    {
        return $this->source('view/frontend/web/js/hyperion/payments.js');
    }

    /**
     * @param string $file
     * @return string
     */
    private function source(string $file): string
    {
        self::assertFileExists(self::MODULE_DIR . '/' . $file);

        return (string)file_get_contents(self::MODULE_DIR . '/' . $file);
    }
}
