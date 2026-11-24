/** Trusted relay attribution is supplied only by in-process callers. */
export function rendererArguments(args: unknown[]): unknown[] {
  return args.map(value => {
    if (!value || typeof value !== "object" || !("relayOrigin" in value)) return value;
    const clean = { ...value };
    delete (clean as Record<string, unknown>).relayOrigin;
    return clean;
  });
}
