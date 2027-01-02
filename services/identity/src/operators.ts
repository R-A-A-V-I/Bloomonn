import { z } from 'zod';
import { OPERATOR_ROLES } from '@bloomonn/contracts';
import { sql, type QueryExecutor } from '@bloomonn/db';

const operatorRow = z.object({
  role: z.enum(OPERATOR_ROLES),
  status: z.enum(['active', 'disabled']),
});

/** Platform table; call outside a tenant transaction, only with the signed-in person's own ID. */
export function findOperator(tx: QueryExecutor, userId: string) {
  return tx.maybeOne(
    operatorRow,
    sql`SELECT role, status FROM platform_operators WHERE user_id = ${userId}`,
  );
}
