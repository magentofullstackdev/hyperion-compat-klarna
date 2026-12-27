// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
import { defineConfig } from 'vitest/config';

export default defineConfig({
    // The element under test lives beside this directory, in view/frontend/web/.
    server: { fs: { allow: ['..'] } },
    test: {
        environment: 'jsdom',
        include: ['test/**/*.test.js'],
        restoreMocks: true,
    },
});
