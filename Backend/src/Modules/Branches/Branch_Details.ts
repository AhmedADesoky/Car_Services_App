import { z } from 'zod';

const weekdays = z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
const localTime = z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/);
const timeRange = z
  .strictObject({
    opensAt: localTime,
    closesAt: localTime.or(z.literal('24:00')),
  })
  .refine(({ opensAt, closesAt }) => opensAt < closesAt, 'Opening time must precede closing time');

const dailyHours = z
  .array(timeRange)
  .max(12)
  .refine((ranges) => {
    const sorted = [...ranges].sort((left, right) => left.opensAt.localeCompare(right.opensAt));
    return sorted.every((range, index) => index === 0 || sorted[index - 1].closesAt <= range.opensAt);
  }, 'Opening intervals must not overlap');

export const Patch_Branch_Details = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    address: z.string().trim().min(1).max(500).nullable().optional(),
    phone: z
      .string()
      .regex(/^\+[1-9][0-9]{7,14}$/)
      .nullable()
      .optional(),
    openingHours: z.partialRecord(weekdays, dailyHours).nullable().optional(),
    receiptPrefix: z
      .string()
      .regex(/^[A-Z0-9-]{2,10}$/)
      .nullable()
      .optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'Supply a branch detail to update');
