import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, defineServiceEnv, loadConfig, mtlsFiles } from './config.js';

const schema = defineServiceEnv({ EXTRA: z.string().min(1) });
const base = {
  CELL_ID: 'cell-local-1',
  DATABASE_URL: 'postgres://tenancy_app:secret-value@127.0.0.1:5432/tenancy',
  EXTRA: 'x',
};

describe('service configuration', () => {
  it('applies defaults and service-specific settings', () => {
    const config = loadConfig(schema, { ...base, GRPC_INSECURE_LOCAL: 'true' });
    expect(config.NODE_ENV).toBe('development');
    expect(config.GRPC_BIND_ADDRESS).toBe('127.0.0.1:50051');
    expect(config.GRPC_INSECURE_LOCAL).toBe(true);
    expect(config.EXTRA).toBe('x');
    expect(mtlsFiles(config)).toBeUndefined();
  });

  it('requires mTLS or an explicit local opt-out', () => {
    expect(() => loadConfig(schema, base)).toThrow(/GRPC_INSECURE_LOCAL=true/);
  });

  it('requires mTLS in production and refuses the insecure flag there', () => {
    const run = () =>
      loadConfig(schema, { ...base, NODE_ENV: 'production', GRPC_INSECURE_LOCAL: 'true' });
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/not allowed in production/);
    expect(run).toThrow(/mTLS is required in production/);
  });

  it('requires all three TLS files together', () => {
    expect(() => loadConfig(schema, { ...base, GRPC_TLS_CA_PATH: '/ca.pem' })).toThrow(/together/);
    const config = loadConfig(schema, {
      ...base,
      NODE_ENV: 'production',
      GRPC_TLS_CA_PATH: '/ca.pem',
      GRPC_TLS_CERT_PATH: '/cert.pem',
      GRPC_TLS_KEY_PATH: '/key.pem',
    });
    expect(mtlsFiles(config)).toEqual({
      caPath: '/ca.pem',
      certPath: '/cert.pem',
      keyPath: '/key.pem',
    });
  });

  it('never echoes values in errors', () => {
    try {
      loadConfig(schema, { ...base, DATABASE_URL: 'mysql://user:secret-value@host/db' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toContain('DATABASE_URL');
      expect(String(error)).not.toContain('secret-value');
    }
  });
});
