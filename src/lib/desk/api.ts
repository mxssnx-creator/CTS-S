import { createServerFn } from "@tanstack/react-start";

export const getDesk = createServerFn({ method: "GET" }).handler(async () => {
  const { tickAndSnapshot } = await import("@/lib/desk/engine.server");
  return tickAndSnapshot();
});

export const deskAct = createServerFn({ method: "POST" })
  .validator((data: Record<string, unknown>) => data)
  .handler(async ({ data }) => {
    const { handle } = await import("@/lib/desk/engine.server");
    return handle(data);
  });
