import { OperationError } from "../errors";
import { bytesToHex, randomBytes } from "./bytes";

export function generateSqn(): string {

    try {
        // 48 bits = 6 bytes (each byte is 8 bits), as 12 uppercase hexadecimal digits
        const maxBytes: number = 6;
        return bytesToHex(randomBytes(maxBytes));
    } catch (error) {
        console.error(`Error generating SQN: ${error}`);
        throw new OperationError(`SQN generation failed: ${error}`);
    }

}
