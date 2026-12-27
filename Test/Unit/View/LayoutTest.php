<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\View;

use PHPUnit\Framework\TestCase;

/**
 * The layout removes one block of Klarna's extension, on the page of the Hyperion checkout only.
 */
class LayoutTest extends TestCase
{
    private const LAYOUT_DIR = __DIR__ . '/../../../view/frontend/layout/';

    public function testShipsNoOtherLayoutFile(): void
    {
        $files = [];
        foreach (new \FilesystemIterator(self::LAYOUT_DIR) as $file) {
            self::assertInstanceOf(\SplFileInfo::class, $file);
            $files[] = $file->getFilename();
        }

        self::assertSame(['hyperion_checkout_index.xml'], $files);
    }

    public function testOnlyRemovesTheHeadScriptOfTheExtension(): void
    {
        $document = new \DOMDocument();
        self::assertTrue($document->load(self::LAYOUT_DIR . 'hyperion_checkout_index.xml'));
        $layout = new \DOMXPath($document);

        self::assertSame(
            'true',
            $layout->evaluate('string(/page/body/referenceBlock[@name="klarna.interoperability.header"]/@remove)')
        );
        self::assertSame(2.0, $layout->evaluate('count(/page//*)'), 'The body and one instruction.');
    }
}
