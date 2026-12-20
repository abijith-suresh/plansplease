import type { Data, Input, Reply } from "../src/protocol";

type Operation = "list" | "delete" | "settings get" | "settings set" | "status";

export const describe = (cause: unknown) =>
  cause instanceof Error ? cause.message : "The operation could not finish.";

// Kept per tab so a reload stays signed in. Only this page's own scripts can read it.
const KEY = "session";

export function createApi(onEnded: (message: string) => void) {
  let token = sessionStorage.getItem(KEY);

  function keep(value: string | null) {
    token = value;
    if (value) sessionStorage.setItem(KEY, value);
    else sessionStorage.removeItem(KEY);
  }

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
    }).catch(() => {
      const message = "plansplease stopped.";
      onEnded(message);
      throw new Error(message);
    });
    if (response.status === 401 && token) {
      keep(null);
      onEnded("This browser session ended.");
    }
    const reply: Reply<T> = await response.json();
    if (!reply.ok) throw new Error(reply.error.message);
    return reply.data;
  }

  return {
    signedIn: () => token !== null,
    async signIn(code: string) {
      keep(null);
      keep((await post<{ token: string }>("session", { code })).token);
    },
    call<Name extends Operation>(name: Name, input: Input<Name>) {
      return post<Data<Name>>(name.replace(" ", "/"), input);
    },
    async end(action: "stop" | "logout") {
      await post(action, {});
      keep(null);
    },
  };
}

export type Api = ReturnType<typeof createApi>;
