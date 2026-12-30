import assert from 'node:assert/strict'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, test } from 'vitest'
import { resetDatabase, rows } from './helpers.ts'
import reference from './sansoul-schema.json' with { type: 'json' }

const normal = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').replace(/\s*([(),;=<>])\s*/g, '$1').trim()

describe('shop schema', () => {
  beforeAll(async () => { await resetDatabase() })

  // Orders move from SanSoul with a copy of the base, so both must be the same (phase 6 of the plan).
  test('is the one SanSoul reaches with its migrations, plus what this engine adds', async () => {
    const own = Object.fromEntries((await rows("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'sansolea_shop_migrations'")).map(row => [`${row.type} ${row.name}`, normal(row.sql)]))
    const expected = Object.fromEntries(reference.schema.map(([type, name, , sql]) => [`${type} ${name}`, normal(sql)]))
    const added = Object.keys(own).filter(name => !(name in expected))
    assert.deepEqual(added.sort(), ['index contacts_consent_ref', 'index external_quotes_by_request', 'index external_quotes_old', 'index invoice_deliveries_by_invoice', 'index order_rates_with_place', 'index orders_newest', 'index quote_links_quote', 'index quote_outbox_due', 'index quote_outbox_quote', 'index quotes_newest', 'index refunds_by_order', 'index refunds_one_open', 'table external_quotes', 'table invoice_deliveries', 'table order_billing', 'table order_rates', 'table order_shipments', 'table order_tax_evidence', 'table quote_links', 'table quote_outbox', 'table refund_items', 'table refunds'])
    // One column more, at the end: a copy goes in with the names of its columns.
    expected['table order_delivery_details'] = expected['table order_delivery_details'].replace(/\)$/, ',id_document TEXT)')
    expected['table orders'] = expected['table orders'].replace(/\)$/, ',session_closed_at INTEGER)')
    assert.deepEqual(Object.fromEntries(Object.entries(own).filter(([name]) => name in expected)), expected)
    assert.deepEqual((await rows('SELECT operation FROM commerce_operation_cursors ORDER BY operation')).map(row => row.operation), reference.cursors)
  })

  test('an order keeps what was bought: its snapshot cannot be changed', async () => {
    const insert = "INSERT INTO orders (id, idempotency_key, catalog_release, currency, amount_total_minor, snapshot_json, payment_status, fulfillment_status, created_at, updated_at, expires_at) VALUES ('o1', 'k1', 'r', 'eur', 100, '{}', 'pending', 'awaiting_payment', 1, 1, 9)"
    await env.COMMERCE_DB.prepare("INSERT INTO commerce_idempotency (idempotency_key, request_hash, order_id, snapshot_json, status, created_at, updated_at, expires_at) VALUES ('k1', 'h', 'o1', '{}', 'creating', 1, 1, 9)").run()
    await env.COMMERCE_DB.prepare(insert).run()
    await assert.rejects(env.COMMERCE_DB.prepare("UPDATE orders SET snapshot_json = '{\"a\":1}' WHERE id = 'o1'").run(), /order_snapshot_immutable/)
  })

  // On the Free plan D1 charges by rows read: the queries that run with every purchase use an index.
  test('frequent queries do not read whole tables', async () => {
    for (const sql of [
      "SELECT id FROM orders INDEXED BY orders_maintenance_rotation WHERE payment_status IN ('pending', 'failed', 'partially_refunded') AND payment_status = 'pending' AND expires_at <= 1 ORDER BY created_at, id LIMIT 20",
      "SELECT i.*, o.payment_status FROM commerce_idempotency i LEFT JOIN orders o ON o.id = i.order_id WHERE i.idempotency_key = 'x'",
      "SELECT * FROM orders WHERE payment_intent_id = 'x'",
      "SELECT status FROM webhook_events WHERE event_id = 'x'",
      "SELECT event_key FROM outbox WHERE status = 'pending' AND next_attempt_at <= 1 ORDER BY next_attempt_at, event_key LIMIT 1",
      "SELECT event_type FROM outbox WHERE event_key >= 'x:' AND event_key < 'x;'",
      "SELECT * FROM refunds WHERE status = 'requested' AND updated_at <= 1 ORDER BY updated_at LIMIT 2",
      "SELECT o.id FROM orders o WHERE (o.created_at, o.id) < (1, 'x') ORDER BY o.created_at DESC, o.id DESC LIMIT 31",
      "SELECT id, request_hash, result_json FROM external_quotes WHERE request_hash IN ('a', 'b') AND expires_at > 1 ORDER BY created_at, id",
      'DELETE FROM external_quotes WHERE expires_at < 1',
      "UPDATE stock_reservations SET status = 'expired' WHERE order_id = 'x' AND status = 'held'"
    ]) {
      const plan = (await rows(`EXPLAIN QUERY PLAN ${sql}`)).map(row => String(row.detail))
      assert.ok(plan.some(line => /SEARCH|USING (COVERING )?INDEX/.test(line)) && !plan.some(line => /^SCAN \w+$/.test(line)), `${sql}\n${plan.join('\n')}`)
    }
  })
})
