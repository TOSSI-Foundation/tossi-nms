// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { InvalidDataError } from "../errors";

// Random bytes and hex for the SIM generators, without Node's crypto module: in the browser that module is a full
// crypto polyfill (about 300 KB) loaded with the Subscribers page. crypto.getRandomValues is in every browser, on
// plain HTTP too, and in Node.

export function randomBytes(length: number): Uint8Array {
    return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

export function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function hexToBytes(hex: string): Uint8Array {
    if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) {
        throw new InvalidDataError("Hex data must be whole bytes (two hexadecimal digits each).");
    }
    return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}
