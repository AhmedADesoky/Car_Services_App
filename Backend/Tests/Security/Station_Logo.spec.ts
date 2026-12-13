import { checkLogo, MAX_LOGO_BYTES, sniffImage } from '../../src/Common/Storage/Station_Logo';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

describe('Station logo upload checks', () => {
  it('recognises PNG and JPEG by their bytes', () => {
    expect(sniffImage(PNG)).toBe('image/png');
    expect(sniffImage(JPEG)).toBe('image/jpeg');
  });

  it('rejects other files even if they claim to be images', () => {
    expect(sniffImage(Buffer.from('<svg onload="x()"></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from('GIF89a......'))).toBeNull();
    expect(() => checkLogo(Buffer.from('%PDF-1.7 ....'))).toThrow(/PNG or JPEG/);
  });

  it('rejects a missing or JSON body', () => {
    expect(() => checkLogo(undefined)).toThrow(/PNG or JPEG/);
    expect(() => checkLogo({ data: 'abc' })).toThrow(/PNG or JPEG/);
  });

  it('rejects logos over 1 MB', () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_LOGO_BYTES)]);
    expect(() => checkLogo(big)).toThrow(/1 MB/);
  });

  it('accepts a small PNG', () => {
    expect(checkLogo(PNG).type).toBe('image/png');
  });
});
