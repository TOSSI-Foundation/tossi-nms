import { InvalidDataError, OperationError } from "../errors";
import { bytesToHex, hexToBytes, randomBytes } from "./bytes";


export function generateRandomKey(): string {
    // Generate 128 bits = 16 bytes in HEX
    return bytesToHex(randomBytes(16));
}

// The AES S-box (FIPS-197, figure 7), row by row
const SBOX = hexToBytes(
    "637c777bf26b6fc53001672bfed7ab76ca82c97dfa5947f0add4a2af9ca472c0" +
    "b7fd9326363ff7cc34a5e5f171d8311504c723c31896059a071280e2eb27b275" +
    "09832c1a1b6e5aa0523bd6b329e32f8453d100ed20fcb15b6acbbe394a4c58cf" +
    "d0efaafb434d338545f9027f503c9fa851a3408f929d38f5bcb6da2110fff3d2" +
    "cd0c13ec5f974417c4a77e3d645d197360814fdc222a908846eeb814de5e0bdb" +
    "e0323a0a4906245cc2d3ac629195e479e7c8376d8dd54ea96c56f4ea657aae08" +
    "ba78252e1ca6b4c6e8dd741f4bbd8b8a703eb5664803f60e613557b986c11d9e" +
    "e1f8981169d98e949b1e87e9ce5528df8ca1890dbfe6426841992d0fb054bb16"
);

// Multiplication by x (that is, by 2) in AES's field GF(2^8)
function xtime(byte: number): number {
    return ((byte << 1) ^ (byte & 0x80 ? 0x1b : 0)) & 0xff;
}

/**
 * Using aes128EncryptBlock, only a single 16-byte block is encrypted.
 * AES-GCM, AES-CTR or AES-CBC's strength lies in deriving unique ciphertexts for cryptographic
 * randomization on processing multiple blocks. Since the code only encrypts one standalone block,
 * there will be no observable differences  among any AES encryption modes.
 * The block cipher itself is AES-128 as FIPS-197 specifies it, computed here rather than with
 * Node's crypto module (see ./bytes); the tests check it against FIPS-197 and 3GPP TS 35.208.
 */
export function aes128EncryptBlock(key: Uint8Array, data: Uint8Array): Uint8Array {
    if (key.length !== 16) {
        const errorMessage = "Key must be 16 bytes (128 bits) for AES-128 encryption.";
        console.error(errorMessage);
        throw new InvalidDataError(errorMessage);
    }
    if (data.length !== 16) {
        const errorMessage = "Input data must be 16 bytes (128 bits) for AES-128 encryption.";
        console.error(errorMessage);
        throw new InvalidDataError(errorMessage);
    }
    // Key expansion: 11 round keys of 16 bytes, made one 4-byte word at a time
    const w = new Uint8Array(176);
    w.set(key);
    for (let i = 16, rcon = 1; i < 176; i += 4) {
        let word = [w[i - 4], w[i - 3], w[i - 2], w[i - 1]];
        if (i % 16 === 0) {
            word = [SBOX[word[1]] ^ rcon, SBOX[word[2]], SBOX[word[3]], SBOX[word[0]]];
            rcon = xtime(rcon);
        }
        for (let j = 0; j < 4; j++) w[i + j] = w[i + j - 16] ^ word[j];
    }
    // The state holds the block column by column (byte i is in row i % 4); round 0 only adds the first round key
    let state = Uint8Array.from(data, (byte, i) => byte ^ w[i]);
    for (let round = 1; round <= 10; round++) {
        // SubBytes and ShiftRows: row r moves r columns to the left
        const next = Uint8Array.from(state, (_, i) => SBOX[state[(i + 4 * (i % 4)) % 16]]);
        // MixColumns, in every round but the last
        if (round < 10) {
            for (let c = 0; c < 16; c += 4) {
                const a0 = next[c], a1 = next[c + 1], a2 = next[c + 2], a3 = next[c + 3];
                const all = a0 ^ a1 ^ a2 ^ a3;
                next[c] ^= all ^ xtime(a0 ^ a1);
                next[c + 1] ^= all ^ xtime(a1 ^ a2);
                next[c + 2] ^= all ^ xtime(a2 ^ a3);
                next[c + 3] ^= all ^ xtime(a3 ^ a0);
            }
        }
        // AddRoundKey
        state = Uint8Array.from(next, (byte, i) => byte ^ w[16 * round + i]);
    }
    return state;
}

export function bufferXor(buf1: Uint8Array, buf2: Uint8Array): Uint8Array {
    if (buf1.length !== buf2.length) {
        const errorMessage = "Buffers must have the same length for XOR.";
        console.error(errorMessage);
        throw new InvalidDataError(errorMessage);
    }
    return Uint8Array.from(buf1, (b, i) => b ^ buf2[i]);
}

// Milenage's OPc: OP encrypted with Ki (AES-128), XOR OP, in uppercase hex (3GPP TS 35.206)
export function opcFrom(ki: string, op: string): string {
    const opBytes = hexToBytes(op);
    return bytesToHex(bufferXor(aes128EncryptBlock(hexToBytes(ki), opBytes), opBytes));
}


export function generateOpc(): {opc: string; ki: string }{
    const op = generateRandomKey();
    const ki = generateRandomKey();
    try {
        // Return OPc and Ki as uppercase hexadecimal strings (OP itself is not kept)
        return {
            opc: opcFrom(ki, op),
            ki: ki,
        };
    } catch (error) {
        const errorMessage = `Failed to generate OPc: ${error instanceof Error ? error.message : String(error)}`;
        console.error(errorMessage);
        throw new OperationError(errorMessage);
    }
}
