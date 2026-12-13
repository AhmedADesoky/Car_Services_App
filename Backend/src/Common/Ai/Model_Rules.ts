import { z } from 'zod';

/**
 * Promotion rule for a station's fine-tuned plate model (AI plan, per-station MLOps step 5). Computed by the SERVER
 * from metrics.json, never trusted from the notebook's own "eligible" flag:
 *   - on the station's held-out test photos the new model reads MORE plates exactly than the model it replaces, and
 *   - on the platform's public Kuwaiti regression set it is not worse by more than half a point.
 */
export const PLATFORM_TOLERANCE = 0.005;
export const MIN_STATION_TEST = 20;

const Score = z.object({ n: z.number().int().min(0), base_exact: z.number().min(0).max(1), new_exact: z.number().min(0).max(1) }).passthrough();
export const Metrics_Schema = z.object({
  station_test: Score,
  platform_test: Score,
  station_val: Score.optional(),
  train_samples: z.number().int().min(0).optional(),
  epochs: z.number().int().min(0).optional(),
}).passthrough();
export type Model_Metrics = z.infer<typeof Metrics_Schema>;

export function eligibility(m: Model_Metrics): { eligible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (m.station_test.n < MIN_STATION_TEST) reasons.push('STATION_TEST_TOO_SMALL');
  if (!(m.station_test.new_exact > m.station_test.base_exact)) reasons.push('NOT_BETTER_ON_STATION');
  if (m.platform_test.n < 1) reasons.push('NO_PLATFORM_TEST');
  if (m.platform_test.new_exact < m.platform_test.base_exact - PLATFORM_TOLERANCE) reasons.push('PLATFORM_REGRESSION');
  return { eligible: reasons.length === 0, reasons };
}
