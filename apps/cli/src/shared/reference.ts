import { PlanspleaseError } from "../protocol.ts";

// Parse the raw target before URL normalization can hide a traversal attempt.
export function reference(target: string) {
  const match = /^([\w-]{21})(?:\/(.*))?$/.exec(target);
  if (!match?.[1]) throw new PlanspleaseError("InputInvalid");
  const id = match[1];
  if (!match[2]) return { id };
  const path = match[2]
    .split("/")
    .map((segment) => {
      let part: string;
      try {
        part = decodeURIComponent(segment);
      } catch {
        throw new PlanspleaseError("InputInvalid");
      }
      if (!part || part === "." || part === ".." || /[\\/\0]/.test(part))
        throw new PlanspleaseError("InputInvalid");
      return part;
    })
    .join("/");
  return { id, path };
}
