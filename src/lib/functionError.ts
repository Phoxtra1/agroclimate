/** Reads the server's own error message from a failed backend function call. */
export async function functionErrorMessage(error: unknown, data?: { error?: string } | null): Promise<string | undefined> {
  if (data?.error) return data.error;
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.clone === "function") {
    const body = await ctx.clone().json().catch(() => null);
    if (body?.error) return String(body.error);
  }
  return (error as Error | null)?.message;
}
