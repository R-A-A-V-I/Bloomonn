import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVENT_TOPICS } from '@bloomonn/contracts';
import { assertEmailConfig, createEmailSender, type EmailSender } from '@bloomonn/email';
import { createClientCredentials } from '@bloomonn/grpc';
import { startOutboxPublisher } from '@bloomonn/messaging';
import type { Logger } from '@bloomonn/observability';
import { createGrpcService, mtlsFiles, type GrpcService } from '@bloomonn/service-kit';
import { Background, createDatabase, TenancyModule } from './app.module.js';
import { BillingService } from './billing.service.js';
import { BillingClock } from './clock.js';
import { assertTenancyConfig, SERVICE_NAME, type TenancyConfig } from './config.js';
import { CONTROL_PLANE_CONTEXT_FREE } from './controlplane.controller.js';
import { ControlPlaneService } from './controlplane.service.js';
import { IdentityProvisioningClient, type IdentityProvisioning } from './identity-client.js';
import { ProvisioningService } from './provisioning.js';
import { CONTEXT_FREE_METHODS } from './registry.controller.js';
import { StripeProvider, type PaymentProvider } from './stripe.js';
import { startWorker } from './worker.js';

const protoFile = (name: string) =>
  fileURLToPath(import.meta.resolve(`@bloomonn/contracts/proto/platform/${name}`));
const registryProto = protoFile('tenancy/v1/tenancy.proto');
// The proto root (the folder holding `platform/`), so imports between contract files resolve.
const protoRoot = dirname(dirname(dirname(dirname(registryProto))));

export const HEALTH_SERVICE_NAME = 'platform.tenancy.v1.TenantRegistryService';
const PROVISIONING_IDLE_MS = 1_000;

export interface TenancyRuntime extends GrpcService {
  billing: BillingService;
  provisioning: ProvisioningService;
  clock: BillingClock;
}

export interface TenancyOptions {
  url?: string;
  /** Replacements for tests. */
  identity?: IdentityProvisioning;
  email?: EmailSender;
  provider?: PaymentProvider;
  now?: () => Date;
  /** False leaves provisioning and the billing clock for the caller to run step by step. */
  workers?: boolean;
}

/**
 * Builds the tenancy and billing service. Refuses to start with a database role that could bypass
 * row-level security. Call `start()` on the result to listen and begin background work.
 */
export async function createTenancyService(
  config: TenancyConfig,
  logger: Logger,
  options: TenancyOptions = {},
): Promise<TenancyRuntime> {
  assertTenancyConfig(config);
  assertEmailConfig(config);
  const db = createDatabase(config);
  const background = new Background();
  try {
    await db.assertSafeRuntimeRole();
    const email = options.email ?? createEmailSender(config);
    let identity = options.identity;
    if (!identity) {
      const credentials = await createClientCredentials(mtlsFiles(config), {
        insecureLocalDevelopment: config.GRPC_INSECURE_LOCAL,
      });
      const client = new IdentityProvisioningClient(config.IDENTITY_GRPC_ADDRESS, credentials);
      background.onStop(() => client.close());
      identity = client;
    }
    const provider =
      options.provider ??
      (config.STRIPE_SECRET_KEY && config.STRIPE_WEBHOOK_SECRET
        ? new StripeProvider(config.STRIPE_SECRET_KEY, config.STRIPE_WEBHOOK_SECRET)
        : undefined);
    const settings = {
      cellId: config.CELL_ID,
      issuer: {
        name: config.BILLING_ISSUER_NAME,
        address: config.BILLING_ISSUER_ADDRESS,
        taxId: config.BILLING_ISSUER_TAX_ID,
      },
      invoicePrefix: config.BILLING_INVOICE_PREFIX,
      paymentTermsDays: config.BILLING_PAYMENT_TERMS_DAYS,
    };
    const billing = new BillingService(db, settings, provider, logger, options.now);
    const provisioning = new ProvisioningService(db, billing, identity, config, logger);
    const controlPlane = new ControlPlaneService(db, billing, provisioning);
    const clock = new BillingClock(db, billing, email, config, logger, options.now);

    const grpc = await createGrpcService({
      module: TenancyModule.register({
        config,
        db,
        background,
        billing,
        provisioning,
        controlPlane,
      }),
      protoPackage: ['platform.tenancy.v1', 'platform.billing.v1', 'platform.controlplane.v1'],
      protoPath: [
        registryProto,
        protoFile('billing/v1/billing.proto'),
        protoFile('controlplane/v1/controlplane.proto'),
      ],
      includeDirs: [protoRoot],
      healthServices: [
        HEALTH_SERVICE_NAME,
        'platform.billing.v1.BillingService',
        'platform.controlplane.v1.ControlPlaneService',
      ],
      contextFreeMethods: [
        ...CONTEXT_FREE_METHODS,
        ...CONTROL_PLANE_CONTEXT_FREE,
        'handlePaymentWebhook',
      ],
      config,
      logger,
      ...(options.url ? { url: options.url } : {}),
    });

    return {
      ...grpc,
      billing,
      provisioning,
      clock,
      async start() {
        const publisher = await startOutboxPublisher({
          database: db,
          brokers: config.KAFKA_BROKERS,
          clientId: SERVICE_NAME,
          replicationFactor: config.KAFKA_REPLICATION_FACTOR,
          topics: EVENT_TOPICS.tenancy,
          onError: (error) => logger.error({ err: error }, 'outbox relay error'),
          onFailedEvent: (eventId) => logger.error({ eventId }, 'outbox event failed permanently'),
        });
        background.onStop(() => publisher.stop());
        await grpc.start();
        if (options.workers === false) return;
        for (const worker of [
          startWorker(() => provisioning.tick(), {
            idleMs: PROVISIONING_IDLE_MS,
            onError: (error) => logger.error({ err: error }, 'provisioning worker error'),
          }),
          startWorker(() => clock.tick(), {
            idleMs: config.BILLING_CLOCK_INTERVAL_SECONDS * 1000,
            onError: (error) => logger.error({ err: error }, 'billing clock error'),
          }),
        ]) {
          background.onStop(() => worker.stop());
        }
      },
    };
  } catch (error) {
    await background.stop();
    await db.close();
    throw error;
  }
}
