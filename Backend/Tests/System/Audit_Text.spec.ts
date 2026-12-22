import { describeAudit, kwd } from '../../src/Common/Audit/Audit_Text';

/** Readable audit text: sentences, KWD, Kuwait time, and no ids or raw JSON on any log screen. */
describe('Audit_Text', () => {
  it('turns a refund into a sentence with KWD', () => {
    const t = describeAudit('receipt.refund', { refund: 'RF-7', receipt: 'R-1042', amountFils: 4500, method: 'cash', reason: 'wrong service' });
    expect(t.title.en).toBe('Refunded 4.500 KWD on receipt R-1042');
    expect(t.title.ar).toContain('4.500 د.ك');
    const labels = t.lines.map((l) => l.label.en);
    expect(labels).toEqual(['Refund number', 'Method', 'Reason']);
    expect(t.lines.find((l) => l.label.en === 'Method')!.value.en).toBe('cash');
  });

  it('formats money with thousands separators', () => {
    expect(kwd(1234567).en).toBe('1,234.567 KWD');
    expect(kwd(-500).en).toBe('-0.500 KWD');
  });

  it('never shows ids, hashes or IP addresses', () => {
    const t = describeAudit('attendance.check_in', { method: 'face', branchId: 'b-1', attemptId: 'a-1', ip: '1.2.3.4' });
    expect(JSON.stringify(t)).not.toMatch(/b-1|a-1|1\.2\.3\.4/);
    expect(t.lines).toEqual([{ label: { en: 'Method', ar: 'الطريقة' }, value: { en: 'face', ar: 'الوجه' } }]);
  });

  it('shows before / after as old → new', () => {
    const t = describeAudit('plan.update', { before: { priceFils: 15000, name: 'Basic' }, change: { priceFils: 18000 } });
    expect(t.lines).toEqual([{ label: { en: 'Price', ar: 'السعر' }, value: { en: '15.000 KWD → 18.000 KWD', ar: '15.000 د.ك ← 18.000 د.ك' } }]);
  });

  it('shows only the nested fields that changed', () => {
    const t = describeAudit('plan.update', { before: { limits: { workers: 51, branches: 5 } }, change: { limits: { workers: 50, branches: 5 } } });
    expect(t.lines.map((l) => `${l.label.en}: ${l.value.en}`)).toEqual(['Workers: 51 → 50']);
  });

  it('shows times in Kuwait time', () => {
    const t = describeAudit('attendance.auto_closed', { checkOutAt: '2026-12-20T20:30:00Z' });
    expect(t.lines[0].value.en).toBe('20 Dec 2026, 23:30');
  });

  it('lists changed fields by name', () => {
    const t = describeAudit('customer.update', { changed: ['name', 'whatsappOptIn'] });
    expect(t.title.en).toBe("Updated a customer's details");
    expect(t.lines[0].value.en).toBe('Name, WhatsApp receipts');
  });

  it('gives unknown actions a readable fallback, not a code', () => {
    const t = describeAudit('order.priority_set', { level: 'high', orderId: 'x' });
    expect(t.title.en).toBe('Order · Priority set');
    expect(t.lines).toEqual([{ label: { en: 'Level', ar: 'المستوى' }, value: { en: 'high', ar: 'high' } }]);
  });
});
