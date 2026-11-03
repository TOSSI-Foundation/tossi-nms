import { generateRandomKey, generateOpc, aes128EncryptBlock,  bufferXor, opcFrom} from "./generateOpc";
import { bytesToHex, hexToBytes } from "./bytes";


describe('Helper Functions Unit Tests', () => {
    describe('generateRandomKey', () => {
        it('should generate a 32-character uppercase hexadecimal string', () => {
            const result = generateRandomKey();
            expect(result).toMatch(/^[A-F0-9]{32}$/);
            expect(result).toHaveLength(32);
        });

        it('should generate a unique key each time it is called', () => {
            const result1 = generateRandomKey();
            const result2 = generateRandomKey();
            expect(result1).not.toBe(result2);
        });
    });

    describe('aes128EncryptBlock', () => {
        it('should correctly encrypt a 16-byte block using AES-128-ECB', () => {
            const key = hexToBytes('0123456789ABCDEF0123456789ABCDEF');
            const data = hexToBytes('1234567890ABCDEF1234567890ABCDEF');
            const expectedCiphertext = Uint8Array.from([
                13, 211, 125, 240, 149, 254, 179, 139, 232, 133, 159, 133, 40, 145, 2, 40
            ]);
            const ciphertext = aes128EncryptBlock(key, data);
            expect(ciphertext).toEqual(expectedCiphertext);
            expect(ciphertext).toBeInstanceOf(Uint8Array);
            expect(ciphertext.length).toBe(16);
        });

        it('should match the AES-128 example of FIPS-197 (appendix C.1)', () => {
            const key = hexToBytes('000102030405060708090A0B0C0D0E0F');
            const data = hexToBytes('00112233445566778899AABBCCDDEEFF');
            expect(bytesToHex(aes128EncryptBlock(key, data))).toBe('69C4E0D86A7B0430D8CDB78070B4C55A');
        });

        it('should throw an error if key length is invalid', () => {
            // Too short key
            const invalidKey = hexToBytes('0123456789ABCDEF');
            const data = hexToBytes('1234567890ABCDEF1234567890ABCDEF');
            expect(() => aes128EncryptBlock(invalidKey, data)).toThrow(
                'Key must be 16 bytes (128 bits) for AES-128 encryption.'
            );
        });

        it('should throw an error if input data is empty', () => {
            const key = hexToBytes('0123456789ABCDEF0123456789ABCDEF');
            // Empty data block
            const invalidData = hexToBytes('');
            expect(() => aes128EncryptBlock(key, invalidData)).toThrow(
                'Input data must be 16 bytes (128 bits) for AES-128 encryption.');
        });
    });

    describe('bufferXor', () => {
        it('should correctly XOR two buffers of equal length', () => {
            const buf1 = Uint8Array.from([0xAA, 0xBB, 0xCC]);
            const buf2 = Uint8Array.from([0x11, 0x22, 0x33]);
            const expected = Uint8Array.from([0xBB, 0x99, 0xFF]);

            const result = bufferXor(buf1, buf2);
            expect(result).toEqual(expected);
        });

        it('should throw an error if buffers are not in equal length', () => {
            const buf1 = Uint8Array.from([0xAA, 0xBB]);
            const buf2 = Uint8Array.from([0x11, 0x22, 0x33]);

            expect(() => bufferXor(buf1, buf2)).toThrow('Buffers must have the same length for XOR.');
        });

        it('should return a buffer with all zeros when XORed with itself', () => {
            const buf = Uint8Array.from([0xAA, 0xBB, 0xCC]);
            const expected = Uint8Array.from([0x00, 0x00, 0x00]);

            const result = bufferXor(buf, buf);
            expect(result).toEqual(expected);
        });
    });

    describe('hexToBytes', () => {
        it('should reject a string that is not whole hexadecimal bytes', () => {
            expect(() => hexToBytes('ABC')).toThrow('Hex data must be whole bytes (two hexadecimal digits each).');
            expect(() => hexToBytes('ZZ')).toThrow('Hex data must be whole bytes (two hexadecimal digits each).');
        });
    });

    describe('opcFrom', () => {
        it('should derive the OPc of 3GPP TS 35.208 test set 1', () => {
            expect(opcFrom('465B5CE8B199B49FAA5F0A2EE238A6BC', 'CDC202D5123E20F62B6D676AC72CB318')).toBe('CD63CB71954A9F4E48A5994E37A02BAF');
        });
    });

    describe('generateOpc', () => {
        test('should generate valid OPc and Ki as uppercase hex strings', () => {
            const result = generateOpc();
            expect(result.opc).toMatch(/^[A-F0-9]{32}$/);
            expect(result.ki).toMatch(/^[A-F0-9]{32}$/);
        });

    });
});
