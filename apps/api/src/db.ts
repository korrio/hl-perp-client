import postgres from 'postgres'

export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:password@localhost:54321/aegis'

export const ELECTRIC_URL =
  process.env.ELECTRIC_URL ?? 'http://localhost:3000'

export const sql = postgres(DATABASE_URL, {
  max: 15,
  idle_timeout: 20,
  connect_timeout: 10,
})

/**
 * Executes a callback inside a Postgres transaction and returns both the
 * callback result and the 32-bit Postgres transaction ID (txid) used by
 * ElectricSQL + TanStack DB (`collection.utils.awaitTxId(txid)`) for
 * flicker-free optimistic mutation reconciliation.
 */
export async function withTxid<T>(
  fn: (tx: postgres.TransactionSql) => Promise<T>
): Promise<{ data: T; txid: number }> {
  return sql.begin(async (tx) => {
    const data = await fn(tx)
    const rows = await tx<{ txid: string }[]>`
      SELECT pg_current_xact_id()::xid::text AS txid
    `
    return {
      data,
      txid: Number(rows[0].txid),
    }
  })
}
