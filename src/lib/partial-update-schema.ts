import { z } from "zod";

/** Validate supplied fields without applying creation defaults to omitted fields. */
export function partialUpdateSchema<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) {
  return z.unknown().transform((input, context) => {
    const parsed = schema.partial().safeParse(input);
    if (!parsed.success) {
      parsed.error.issues.forEach((issue) => context.addIssue({ ...issue }));
      return z.NEVER;
    }

    const supplied = input as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed.data).filter(([key]) => supplied[key] !== undefined),
    ) as typeof parsed.data;
  });
}
