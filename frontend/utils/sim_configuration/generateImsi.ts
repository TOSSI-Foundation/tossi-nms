import { InvalidDataError } from "@/utils/errors";
import { randomBytes } from "./bytes";

export function generateUniqueImsi(
    // 3 digits
    mcc: string,
    // 2 or 3 digits
    mnc: string,
): string {

    // Validate MCC
    if (!/^\d{3}$/.test(mcc)) {
        const errorMessage = "Invalid MCC. It must be exactly 3 digits.";
        console.error(`generateUniqueImsi Error: ${errorMessage}`);
        throw new InvalidDataError(errorMessage);
    }

    // Validate MNC (2 or 3 digits)
    if (!/^\d{2,3}$/.test(mnc)) {
        const errorMessage = "Invalid MNC. It must be 2 or 3 digits.";
        console.error(`generateUniqueImsi Error: ${errorMessage}`);
        throw new InvalidDataError(errorMessage);
    }

    // An IMSI is 15 digits: the MSIN takes what MCC and MNC leave (10 digits after a 2-digit MNC, 9 after a 3-digit
    // one). One random byte per digit, each mapped to 0–9.
    const msin = Array.from(randomBytes(15 - mcc.length - mnc.length), byte => Math.floor(byte / 25.6)).join('');
    // Concatenate MCC, MNC, and MSIN
    return`${mcc}${mnc}${msin}`;
}

