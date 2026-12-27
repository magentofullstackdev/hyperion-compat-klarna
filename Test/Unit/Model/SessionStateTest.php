<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit\Model;

use Magento\Framework\ObjectManager\ResetAfterRequestInterface;
use Magentofullstackdev\HyperionCompatKlarna\Model\SessionState;
use PHPUnit\Framework\TestCase;

class SessionStateTest extends TestCase
{
    public function testACartNobodyAskedForIsUnknown(): void
    {
        $state = new SessionState();
        $state->record(7, false);

        self::assertNull($state->hasCallback(42));
    }

    public function testRemembersTheLastAnswerOfEachCart(): void
    {
        $state = new SessionState();
        $state->record(7, true);
        $state->record(42, true);
        $state->record(42, false);

        self::assertTrue($state->hasCallback(7));
        self::assertFalse($state->hasCallback(42));
    }

    public function testForgetsEverythingBetweenRequests(): void
    {
        $state = new SessionState();
        $state->record(42, false);

        // An application server that keeps the object calls the method for this interface only.
        self::assertInstanceOf(ResetAfterRequestInterface::class, $state);
        $state->_resetState();

        self::assertNull($state->hasCallback(42));
    }
}
