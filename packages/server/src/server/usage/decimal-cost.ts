import { z } from "zod";

// Every finite number's shortest decimal is integral at this scale, without monetary rounding.
export const COST_DECIMAL_EXPONENT = -324;
export const ExactCostSchema = z.object({
  coefficient: z
    .string()
    .max(1024)
    .regex(/^(0|[1-9]\d*)$/),
  exponent: z.literal(COST_DECIMAL_EXPONENT),
});
export type ExactCost = z.infer<typeof ExactCostSchema>;
export interface DecimalParts {
  coefficient: bigint;
  exponent: number;
}
export function decimalParts(value: number): DecimalParts {
  if (!Number.isFinite(value) || value < 0)
    throw new RangeError("Cost must be finite and nonnegative");
  const [mantissa, exponent = "0"] = value.toString().split("e");
  const [integer, fraction = ""] = mantissa!.split(".");
  return {
    coefficient: BigInt(integer! + fraction),
    exponent: Number(exponent) - fraction.length,
  };
}
export function costUnits(value: number): bigint {
  const parts = decimalParts(value);
  return parts.coefficient * 10n ** BigInt(parts.exponent - COST_DECIMAL_EXPONENT);
}
export function exactCost(units: bigint): ExactCost {
  return ExactCostSchema.parse({ coefficient: units.toString(), exponent: COST_DECIMAL_EXPONENT });
}
export function projectCost(exact: ExactCost): number {
  return Math.min(Number.MAX_VALUE, Number(`${exact.coefficient}e${exact.exponent}`));
}
