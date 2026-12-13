import { SetMetadata } from '@nestjs/common';

/**
 * Paid features a station chooses (app.plan_features). A station gets ONLY the features in app.tenants.features:
 *   - routes marked @Feature('x') answer 402 FEATURE_NOT_IN_PLAN without it;
 *   - the permissions that only make sense with a feature are dropped from the user's effective permissions
 *     (so the apps hide those screens exactly like a missing permission);
 *   - every enabled feature is added as a virtual permission "feature.<code>" (the apps use it to show / hide parts of a screen).
 */
export const FEATURE_CODES = ['plate_scan', 'face_attendance', 'whatsapp_receipts', 'accounting', 'excel', 'own_ai_model'] as const;
export type Feature_Code = (typeof FEATURE_CODES)[number];

export const FEATURE_PERMISSIONS: Partial<Record<Feature_Code, string[]>> = {
  face_attendance: ['attendance.checkin', 'attendance.view', 'attendance.correct', 'workers.face.enroll'],
  accounting: ['reports.finance', 'accounting.manage'],
  excel: ['data.export', 'data.import'],
};

export const ACCESS_FEATURE = 'access:feature';
/** The station must have ALL these features (checked by the station access guard). */
export const Feature = (...codes: Feature_Code[]) => SetMetadata(ACCESS_FEATURE, codes);

export function effectivePermissions(permissions: string[], features: string[]): string[] {
  const on = new Set(features);
  const blocked = new Set<string>();
  for (const [code, perms] of Object.entries(FEATURE_PERMISSIONS)) if (!on.has(code)) perms!.forEach((p) => blocked.add(p));
  return [...permissions.filter((p) => !blocked.has(p)), ...features.filter((f) => (FEATURE_CODES as readonly string[]).includes(f)).map((f) => `feature.${f}`)];
}
