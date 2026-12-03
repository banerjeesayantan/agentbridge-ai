import { internalQuery } from "./_generated/server";

// Scaffold leftover. The `users` table is not used by the product and has no
// tenant column, so exposing it as a PUBLIC query would list every row to any
// signed-in user of any organization. Internal only: not callable from clients.
export const getMany = internalQuery({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("users").take(100);
  },
});
