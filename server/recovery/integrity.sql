-- Special Finds read-only integrity check (no writes). Every row returned is a problem, except the
-- 'info' rows at the end. Safe to paste into the Neon SQL Editor on any branch. The recovery tools run this file
-- (npm run recovery -- integrity; post-restore; the restore drill), so it is the single definition.
WITH payments AS (
  SELECT order_id,
         count(*) FILTER (WHERE kind = 'payment') AS paid_rows,
         count(*) FILTER (WHERE kind = 'reversal') AS reversal_rows,
         min(method) FILTER (WHERE kind = 'payment') AS paid_method
  FROM payment_transactions GROUP BY order_id
), latest_movement AS (
  SELECT DISTINCT ON (variant_id) variant_id, stock_after
  FROM stock_movements ORDER BY variant_id, created_at DESC, id DESC
)
SELECT 'order payment state' AS check, o.id::text AS ref, o.status || '/' || o.payment_status || '/' || o.payment_method AS detail
FROM orders o LEFT JOIN payments p ON p.order_id = o.id
WHERE NOT (
     (o.status IN ('pending_confirmation', 'cancelled') AND o.payment_status = 'unpaid' AND COALESCE(p.paid_rows, 0) = 0)
  OR (o.status = 'confirmed' AND ((o.payment_status = 'unpaid' AND COALESCE(p.paid_rows, 0) = 0)
                               OR (o.payment_status = 'paid' AND o.payment_method = 'whish' AND p.paid_rows = 1 AND p.paid_method = 'whish')))
  OR (o.status = 'out_for_delivery' AND o.payment_status = 'paid' AND p.paid_rows = 1 AND COALESCE(p.reversal_rows, 0) = 0 AND p.paid_method = o.payment_method)
  OR (o.status = 'delivery_failed' AND ((o.payment_method = 'cod' AND o.payment_status = 'unpaid' AND p.paid_rows = 1 AND p.reversal_rows = 1)
                                     OR (o.payment_method = 'whish' AND o.payment_status = 'paid' AND p.paid_rows = 1 AND COALESCE(p.reversal_rows, 0) = 0)))
)
UNION ALL
SELECT 'payment amount <> order total', t.id::text, t.amount_cents || ' vs ' || o.total_cents
FROM payment_transactions t JOIN orders o ON o.id = t.order_id
WHERE (t.kind = 'payment' AND t.amount_cents <> o.total_cents) OR (t.kind = 'reversal' AND t.amount_cents <> -o.total_cents)
UNION ALL
SELECT 'order totals', o.id::text, o.subtotal_cents || '+' || o.delivery_fee_cents || '<>' || o.total_cents
FROM orders o WHERE o.subtotal_cents + o.delivery_fee_cents <> o.total_cents
   OR o.subtotal_cents <> (SELECT COALESCE(sum(line_total_cents), 0) FROM order_items i WHERE i.order_id = o.id)
UNION ALL
SELECT 'order without items', o.id::text, o.tracking_id FROM orders o WHERE NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id)
UNION ALL
SELECT 'order without notification', o.id::text, o.tracking_id FROM orders o
WHERE NOT EXISTS (SELECT 1 FROM admin_notifications n WHERE n.order_id = o.id) AND false -- notifications may be deleted by the Admin; informational only
UNION ALL
SELECT 'status history does not end at the order status', o.id::text, o.status || ' vs ' || h.to_status
FROM orders o JOIN LATERAL (SELECT to_status FROM order_status_history WHERE order_id = o.id ORDER BY created_at DESC, id DESC LIMIT 1) h ON true
WHERE h.to_status <> o.status
UNION ALL
-- Lines of a Product deleted before archive-only (D26) have no live stock: their movements left with the Variant.
SELECT 'dispatch stock movements <> dispatched quantity', o.id::text, o.status
FROM orders o
WHERE o.status IN ('out_for_delivery', 'delivery_failed')
  AND (SELECT COALESCE(-sum(quantity_change), 0) FROM stock_movements m WHERE m.order_id = o.id AND m.reason = 'order_dispatch')
   <> (SELECT COALESCE(sum(quantity), 0) FROM order_items i WHERE i.order_id = o.id AND i.variant_id IS NOT NULL)
UNION ALL
SELECT 'failed delivery without exact stock return', o.id::text, o.status
FROM orders o
WHERE (o.status <> 'delivery_failed' AND EXISTS (SELECT 1 FROM stock_movements m WHERE m.order_id = o.id AND m.reason = 'delivery_failed_return'))
   OR (o.status = 'delivery_failed' AND (SELECT COALESCE(sum(quantity_change), 0) FROM stock_movements m WHERE m.order_id = o.id AND m.reason = 'delivery_failed_return')
       <> (SELECT COALESCE(sum(quantity), 0) FROM order_items i WHERE i.order_id = o.id AND i.variant_id IS NOT NULL))
UNION ALL
SELECT 'stock movement history disagrees with On hand', v.id::text, v.stock || ' vs ' || l.stock_after
FROM product_variants v JOIN latest_movement l ON l.variant_id = v.id
WHERE COALESCE(v.stock, 0) <> l.stock_after
UNION ALL
SELECT 'negative available on an active variant', s.variant_id::text, s.on_hand || ' on hand, ' || s.reserved || ' reserved'
FROM variant_stock s JOIN product_variants v ON v.id = s.variant_id WHERE v.is_active AND s.on_hand < s.reserved
UNION ALL
SELECT 'active product not sellable', p.id::text, p.slug
FROM products p WHERE p.status = 'active' AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active)
UNION ALL
SELECT 'email stuck processing past its lease', e.id::text, e.message_type || ' lease ' || e.lease_expires_at
FROM email_outbox e WHERE e.status = 'processing' AND e.lease_expires_at < now() - interval '10 minutes'
UNION ALL
-- Append-only history and immutable snapshots depend on these triggers (security sweep WP4/WP7).
SELECT 'protecting trigger missing or disabled', required.relation || '.' || required.trigger_name, ''
FROM (VALUES ('orders', 'orders_protect_snapshot'), ('order_items', 'order_items_immutable'),
             ('order_status_history', 'order_status_history_immutable'), ('payment_transactions', 'payment_transactions_immutable'),
             ('payment_transactions', 'payment_transactions_validate_reversal'), ('stock_movements', 'stock_movements_immutable'),
             ('content_versions', 'content_versions_immutable'), ('email_outbox', 'email_outbox_protect_identity'),
             ('security_events', 'security_events_append_only')) AS required(relation, trigger_name)
WHERE NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.' || required.relation)
                    AND t.tgname = required.trigger_name AND t.tgenabled <> 'D')
UNION ALL
SELECT 'info: failed emails', count(*)::text, string_agg(DISTINCT last_error_code, ',') FROM email_outbox WHERE status = 'failed' HAVING count(*) > 0
UNION ALL
SELECT 'info: pending emails', count(*)::text, min(next_attempt_at)::text FROM email_outbox WHERE status = 'pending' HAVING count(*) > 0
UNION ALL
SELECT 'info: held emails (review, then email:release or email:cancel)', count(*)::text, min(created_at)::text FROM email_outbox WHERE status = 'held' HAVING count(*) > 0
UNION ALL
SELECT 'info: expired emails (never sent)', count(*)::text, max(created_at)::text FROM email_outbox WHERE status = 'expired' HAVING count(*) > 0
UNION ALL
SELECT 'info: unreferenced media files (orphaned uploads / replaced logos)', count(*)::text, pg_size_pretty(sum(byte_size)::bigint)
FROM media_files m
WHERE NOT EXISTS (SELECT 1 FROM product_media pm WHERE pm.media_file_id = m.id)
  AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.image_file_id = m.id)
  AND NOT EXISTS (SELECT 1 FROM brands b WHERE b.logo_file_id = m.id)
  AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.image_file_id = m.id)
HAVING count(*) > 0
UNION ALL
SELECT 'info: expired admin sessions still stored', count(*)::text, '' FROM admin_sessions WHERE expires_at < now() HAVING count(*) > 0
ORDER BY 1, 2;
