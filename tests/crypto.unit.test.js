import { describe, expect, it } from 'vitest';
import cryptoModule from '../src/lib/crypto.js';

const {
  encryptToken,
  decryptToken,
  generatePublicToken,
  buildMercadoPagoSignature,
  verifyMercadoPagoSignature,
} = cryptoModule;

const TEST_AES_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('Criptografia AES-256-GCM e Segurança de Tokens / Webhooks', () => {
  it('criptografa e descriptografa tokens do Mercado Pago com AES-256-GCM usando IV aleatório', () => {
    const rawAccessToken = 'APP_USR-89127398127398-120914-secret-mp-token';

    const enc1 = encryptToken(rawAccessToken, TEST_AES_KEY);
    const enc2 = encryptToken(rawAccessToken, TEST_AES_KEY);

    // Nunca armazena texto plano e cada execução gera IV distinto
    expect(enc1).not.toContain(rawAccessToken);
    expect(enc1).not.toBe(enc2);
    expect(enc1.split(':')).toHaveLength(3);

    expect(decryptToken(enc1, TEST_AES_KEY)).toBe(rawAccessToken);
    expect(decryptToken(enc2, TEST_AES_KEY)).toBe(rawAccessToken);
  });

  it('rejeita adulteração de ciphertext ou authTag no AES-256-GCM', () => {
    const enc = encryptToken('token-secreto-paroquia', TEST_AES_KEY);
    const [iv, tag, cipher] = enc.split(':');

    const tamperedCipher = `${iv}:${tag}:${cipher.slice(0, -2)}ff`;
    expect(() => decryptToken(tamperedCipher, TEST_AES_KEY)).toThrow();

    const wrongKey =
      'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
    expect(() => decryptToken(enc, wrongKey)).toThrow();
  });

  it('gera publicToken criptograficamente seguro, URL-safe e não sequencial', () => {
    const tokens = new Set();
    for (let i = 0; i < 200; i += 1) {
      const t = generatePublicToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{20,24}$/);
      tokens.add(t);
    }
    expect(tokens.size).toBe(200);
  });

  it('valida x-signature do Mercado Pago com timingSafeEqual e rejeita assinaturas adulteradas', () => {
    const secret = 'mp_webhook_secret_super_forte_2026';
    const dataId = '9988776655';
    const xRequestId = 'req-uuid-12345';
    const ts = '1733750000';

    const validHeader = buildMercadoPagoSignature({
      dataId,
      xRequestId,
      ts,
      secret,
    });

    expect(
      verifyMercadoPagoSignature({
        xSignature: validHeader,
        xRequestId,
        dataId,
        secret,
      })
    ).toBe(true);

    // Adulteração do ID do pagamento
    expect(
      verifyMercadoPagoSignature({
        xSignature: validHeader,
        xRequestId,
        dataId: '9988776656',
        secret,
      })
    ).toBe(false);

    // Segredo incorreto
    expect(
      verifyMercadoPagoSignature({
        xSignature: validHeader,
        xRequestId,
        dataId,
        secret: 'outro_segredo',
      })
    ).toBe(false);
  });
});
