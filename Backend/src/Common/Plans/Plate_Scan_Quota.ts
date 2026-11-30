import { z } from 'zod';

// PostgreSQL stores each tenant's monthly plate counter as a signed four-byte integer.
export const MAX_PLATE_SCAN_COUNT = 2_147_483_647;
export const Plan_Quantity = z.number().int().positive().max(MAX_PLATE_SCAN_COUNT).nullable();
export const Plate_Scan_Quota = Plan_Quantity;
