import type { Data, Input, Reply } from "../src/protocol";

type Operation = "list" | "delete" | "settings get" | "settings set" | "status";

export const describe = (cause: unknown) =>
  cause instanceof Error ? cause.message : "The operation could not finish.";

export function createApi(onExpired: () => void) {
  let token: string | undefined;

  async function post<T>(path: string, input: unknown): Promise<T> {
    const response = await fetch(`/api/${path}`, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });
    if (response.status === 401 && token) {
      token = undefined;
      onExpired();
    }
    const reply: Reply<T> = await response.json();
    if (!reply.ok) throw new Error(reply.error.message);
    return reply.data;
  }

  return {
    async signIn(code: string) {
      token = (await post<{ token: string }>("session", { code })).token;
    },
    call<Name extends Operation>(name: Name, input: Input<Name>) {
      return post<Data<Name>>(name.replace(" ", "/"), input);
    },
    async end(action: "stop" | "logout") {
      await post(action, {});
      token = undefined;
    },
  };
}

export type Api = ReturnType<typeof createApi>;
