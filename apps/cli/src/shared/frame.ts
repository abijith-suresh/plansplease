import type { Socket } from "node:net";
import { PlanspleaseError } from "../protocol.ts";

export function readFrame<T>(socket: Socket, limit: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    function data(chunk: Buffer) {
      length += chunk.length;
      const end = chunk.indexOf(10);
      if (length > limit + 1 || (end !== -1 && end !== chunk.length - 1)) {
        socket.off("data", data);
        reject(new PlanspleaseError("InputInvalid"));
        return;
      }
      chunks.push(chunk);
      if (end === -1) return;
      socket.off("data", data);
      try {
        resolve(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))
        );
      } catch {
        reject(new PlanspleaseError("InputInvalid"));
      }
    }
    socket.on("data", data);
    socket.on("error", reject);
    socket.once("close", () => reject(new PlanspleaseError("OutcomeUnknown")));
  });
}
