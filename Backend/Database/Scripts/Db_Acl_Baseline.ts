import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const grant = {
  role: z.string().min(1),
  viaRole: z.string().min(1).nullable(),
  grantor: z.string().min(1).nullable(),
  privilege: z.string().min(1),
  grantOption: z.boolean(),
};

const Finding_Schema = z.discriminatedUnion('code', [
  z.strictObject({
    code: z.literal('object-grant'),
    kind: z.enum(['schema', 'relation', 'column', 'sequence', 'routine']),
    name: z.string().min(1),
    ...grant,
  }),
  z.strictObject({
    code: z.literal('default-grant'),
    scope: z.enum(['global', 'app']),
    kind: z.enum(['relation', 'sequence', 'routine']),
    creator: z.string().min(1),
    ...grant,
  }),
  z.strictObject({ code: z.literal('missing-role'), role: z.string().min(1) }),
  z.strictObject({
    code: z.literal('elevated-role'), role: z.string().min(1), viaRole: z.string().min(1),
    superuser: z.boolean(), bypassRls: z.boolean(), createRole: z.boolean(),
  }),
  z.strictObject({
    code: z.literal('role-membership'), member: z.string().min(1), role: z.string().min(1),
    grantor: z.string().min(1), adminOption: z.boolean(), inheritOption: z.boolean(), setOption: z.boolean(),
  }),
  z.strictObject({ code: z.literal('missing-tenant-table'), name: z.string().min(1) }),
  z.strictObject({
    code: z.literal('invalid-rls'), name: z.string().min(1), enabled: z.boolean(), forced: z.boolean(),
    tenantPolicy: z.boolean(), extraPermissivePolicy: z.boolean(),
  }),
]);

const Proposed_Baseline_Schema = z.strictObject({
  formatVersion: z.literal(1),
  status: z.literal('proposed-unapproved'),
  scope: z.literal('disposable-phase1a-legacy'),
  reviewNote: z.string().min(1),
  findings: z.array(Finding_Schema).min(1),
});

export type Db_Access_Finding = z.infer<typeof Finding_Schema>;

function findingKey(finding: Db_Access_Finding): string {
  return JSON.stringify(Object.keys(finding).sort().map((key) => [key, finding[key as keyof typeof finding]]));
}

export function compareProposedDatabaseBaseline(actual: readonly Db_Access_Finding[]) {
  const path = join(__dirname, 'Proposed_Db_Acl_Baseline.json');
  const baseline = Proposed_Baseline_Schema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const expectedByKey = new Map(baseline.findings.map((finding) => [findingKey(finding), finding]));
  if (expectedByKey.size !== baseline.findings.length) throw new Error('Duplicate proposed database ACL findings');

  const actualByKey = new Map(actual.map((finding) => [findingKey(finding), finding]));
  return {
    added: [...actualByKey].filter(([key]) => !expectedByKey.has(key)).map(([, finding]) => finding),
    removed: [...expectedByKey].filter(([key]) => !actualByKey.has(key)).map(([, finding]) => finding),
  };
}
