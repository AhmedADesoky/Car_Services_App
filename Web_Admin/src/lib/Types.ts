/** Shapes returned by the Admin API (see Backend/src/Platform). */

export interface Station_Request {
  id: string; status: string; plan_code: string; business_name: string; business_name_ar: string | null; contact_name: string;
  contact_phone: string; contact_email: string | null; city: string | null; branches_count: number; workers_count: number;
  locale: string; created_at: string; reviewed_at: string | null; reviewed_by_name: string | null; tenant_id: string | null;
  message?: string | null; review_note?: string | null; features?: string[];
}

export interface Station_Row {
  id: string; station_code: string; display_name: string; legal_name: string; status: string; plan: string; country: string;
  currency: string; created_at: string; active_users: number; invited_users: number; devices: number; plate_scans_month: number;
}

export interface Station_Detail {
  station: {
    id: string; station_code: string; display_name: string; legal_name: string; tax_reg_no: string | null; country: string; currency: string;
    time_zone: string; default_locale: string; status: string; plan_code: string; plan_name: string; plan_limits: Record<string, unknown>;
    contact_name: string | null; contact_phone: string | null; contact_email: string | null; created_at: string;
    deletion_scheduled_at: string | null; source_request_id: string | null; features: string[]; owner_email: string | null;
  };
  logo?: { url: string | null; updatedAt: string | null };
  counts: { active_users: number; invited_users: number; devices: number } | null;
  ownerInvitation: { created_at: string; expires_at: string; used_at: string | null; revoked_at: string | null; username: string; display_name: string; owner_status: string } | null;
}

export interface Plan {
  code: string; name: string; name_ar: string | null; tagline_en: string | null; tagline_ar: string | null; sort_order: number; is_public: boolean;
  highlight: boolean; limits: Record<string, unknown>; price_monthly: string; currency: string; is_active: boolean; stations: number; updated_at: string;
  /** features every station on this plan gets (Free plan after a trial) */
  included_features: string[];
  trial_days: number;
}

/** A station's trial, as the Admin Console "Trial & plan" panel shows it. */
export interface Trial_State {
  stationId: string; status: string; plan: string; phase: 'none' | 'trial' | 'grace' | 'ended';
  startedAt: string | null; endsAt: string | null; graceDays: number; graceEndsAt: string | null; daysLeft: number | null;
  endedAt: string | null; outcome: 'free' | 'paid' | null; remindersSent: number[];
  features: string[]; freeFeatures: string[]; hiddenAfterTrial: string[];
}

/** A paid feature a station can choose (plate scan, face check-in, ...). The station gets only the ones it subscribes to. */
export interface Plan_Feature {
  code: string; name_en: string; name_ar: string; description_en: string; description_ar: string; price_monthly: string;
  needs_limit: string | null; sort_order: number; is_active: boolean; stations: number; updated_at: string;
}

export interface Staff { id: string; email: string; full_name: string; status: string; mfa_enabled: boolean; last_login_at: string | null; created_at: string; department_id: string | null; department: string | null; roles: { id: string; name: string }[] }

export interface Role { id: string; name: string; description: string | null; is_system: boolean; permissions: string[]; members: number }

export interface Permission { code: string; category: string; description: string }

export interface Department { id: string; name: string; description: string | null; members: number }

export interface Bi_Text { en: string; ar: string }
/** Readable form of an audit row, built by the backend (Audit_Text.ts): a sentence and "label: value" lines. */
export interface Audit_Text { title: Bi_Text; lines: { label: Bi_Text; value: Bi_Text }[] }
export interface Audit_Row { seq: string; actor_email: string | null; action: string; target_type: string; target_id: string | null; tenant_id: string | null; station_name?: string | null; details: Record<string, unknown>; ip: string | null; at: string; text?: Audit_Text }

/** Phase 9: one station's training request (metadata only - no plates, no photos). */
export interface Training_Job {
  id: string; tenant_id: string; station_code: string; station_name: string;
  status: 'queued' | 'exported' | 'succeeded' | 'failed' | 'cancelled';
  base_version: string; samples: number; train_samples: number; val_samples: number; test_samples: number;
  created_at: string; exported_at: string | null; finished_at: string | null; error: string | null;
  model_version: string | null; model_status: string | null; model_eligible: boolean | null;
}
