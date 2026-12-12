import { readFile } from 'node:fs/promises';
import { ChannelCredentials, ServerCredentials } from '@grpc/grpc-js';

/**
 * Mutual TLS between services (ADR-0003). Each service has a certificate issued by the internal CA;
 * servers require and verify client certificates.
 */
export interface MtlsFiles {
  caPath: string;
  certPath: string;
  keyPath: string;
}

export interface CredentialOptions {
  /** Present only for local development. Refused when NODE_ENV is production. */
  insecureLocalDevelopment?: boolean;
}

function allowInsecure(options: CredentialOptions): boolean {
  if (!options.insecureLocalDevelopment) return false;
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('Insecure gRPC credentials are not allowed in production');
  }
  return true;
}

async function load(files: MtlsFiles): Promise<[Buffer, Buffer, Buffer]> {
  return Promise.all([readFile(files.caPath), readFile(files.certPath), readFile(files.keyPath)]);
}

export async function createServerCredentials(
  files: MtlsFiles | undefined,
  options: CredentialOptions = {},
): Promise<ServerCredentials> {
  if (!files) {
    if (allowInsecure(options)) return ServerCredentials.createInsecure();
    throw new Error('mTLS certificate files are required');
  }
  const [ca, cert, key] = await load(files);
  return ServerCredentials.createSsl(ca, [{ cert_chain: cert, private_key: key }], true);
}

export async function createClientCredentials(
  files: MtlsFiles | undefined,
  options: CredentialOptions = {},
): Promise<ChannelCredentials> {
  if (!files) {
    if (allowInsecure(options)) return ChannelCredentials.createInsecure();
    throw new Error('mTLS certificate files are required');
  }
  const [ca, cert, key] = await load(files);
  return ChannelCredentials.createSsl(ca, key, cert);
}
