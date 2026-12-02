// What to reorder and why, computed in code so the numbers are readable and testable. Min-max method:
// order up to `target_level` once `quantity` drops to `minimum`. Thresholds match `levelSql` and the client's level
// helper, otherwise the dashboard and this list would disagree about the same product.
//
// Never invent a zero: when the balance means nothing (not counted, or a product that doesn't track stock)
// there is no suggestion, only a 'no_data' status with a reason.

const REORDER_MARGIN = 0.25;                       // same as the client's level helper
const WHOLE_UNITS = ['piece', 'box', 'pack', 'pair'];

/** 50 -> "50", 12.5 -> "12.5". Up to 3 decimals, no trailing zeros. */
const num = n => String(Number(Number(n).toFixed(3)));

/**
 * `status`: 'order_now' (quantity <= minimum), 'order_soon' (quantity <= minimum x 1.25), 'up_to_date',
 * or 'no_data' (balance says nothing, `reason` explains). `order` is how much to order, or null.
 */
function suggestOrder(p) {
    const unit = p.unit || 'piece';
    const none = (reason, why) => ({ status: 'no_data', reason, order: null, unit, why });

    // first on purpose: products that don't track stock are the ones with the most flow
    if (p.control_type === 'no_balance') {
        return none('no_stock_tracking', 'Stock is not tracked: there is no way yet to know when to reorder it.');
    }
    if (p.count_pending) {
        return none('not_counted', 'Nobody has counted it: the quantity on hand is unknown.');
    }
    const quantity = Number(p.quantity);
    const minimum = p.minimum === null || p.minimum === undefined ? null : Number(p.minimum);
    if (minimum === null || !Number.isFinite(minimum)) {
        return none('no_minimum', 'No minimum set: nothing to measure when to reorder against.');
    }
    if (!Number.isFinite(quantity)) return none('not_counted', 'The balance is not a number.');

    const target = p.target_level === null || p.target_level === undefined ? null : Number(p.target_level);
    const status = quantity <= minimum ? 'order_now'
        : quantity <= minimum * (1 + REORDER_MARGIN) ? 'order_soon' : 'up_to_date';

    const have = `There are ${num(quantity)} ${unit}; the minimum is ${num(minimum)}`;

    if (status === 'up_to_date') {
        return { status, reason: null, order: null, unit,
            why: `${have}. It is above the reorder point (${num(minimum * (1 + REORDER_MARGIN))}).` };
    }
    if (target === null || !Number.isFinite(target)) {
        return { status, reason: 'no_target', order: null, unit,
            why: `${have}. Set a target level to know how much to order.` };
    }
    if (target <= minimum) {
        // a target that doesn't exceed the minimum leaves nothing to order: bad data
        return none('invalid_target', `The target level (${num(target)}) does not exceed the minimum (${num(minimum)}): check which one is wrong.`);
    }

    let order = Math.max(target - quantity, 0);
    // half a pair of gloves can't be bought: round up to whole units
    order = WHOLE_UNITS.includes(unit) ? Math.ceil(order) : Number(order.toFixed(3));
    return { status, reason: null, order, unit,
        why: `${have} and the target level is ${num(target)}. Order ${num(order)} ${unit} to reach ${num(target)}.` };
}

const STATUS_ORDER = { order_now: 0, order_soon: 1, up_to_date: 2, no_data: 3 };

/**
 * Suggestions for a product list, most urgent first. 'no_data' products are only counted by reason, not listed:
 * listing them would drown the alert.
 */
function requisition(products) {
    const summary = { order_now: 0, order_soon: 0, up_to_date: 0, no_data: {} };
    const order = [];
    for (const p of products) {
        const s = suggestOrder(p);
        if (s.status === 'no_data') {
            summary.no_data[s.reason] = (summary.no_data[s.reason] ?? 0) + 1;
        } else {
            summary[s.status]++;
            // minimum and target_level go on every row so they can be fixed in place (null = never set)
            if (s.status !== 'up_to_date') order.push({ id: p.id, code: p.code, name: p.name, quantity: Number(p.quantity),
                minimum: p.minimum ?? null, target_level: p.target_level ?? null, ...s });
        }
    }
    order.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.code.localeCompare(b.code));
    return { order, summary };
}

/**
 * Who to order from and how much, for each row in `requisition().order`:
 * groups by the supplier most frequently bought from (distinct purchases = one folio on one day;
 * ties broken by most recent) and proposes an editable order quantity.
 *
 * `suggested`:
 *   - 'level':   target_level minus quantity on hand;
 *   - 'history': no target level, so median quantity per purchase (marked as estimate);
 *   - 'none':    nothing to compute from: 0, ready to type in.
 */
function withSupplier(order, history) {
    const byProduct = new Map();
    for (const h of history) {
        if (!byProduct.has(h.product_id)) byProduct.set(h.product_id, []);
        byProduct.get(h.product_id).push(h);
    }
    return order.map(s => {
        const rows = byProduct.get(s.id) ?? [];
        const best = rows.filter(f => f.supplier_id !== null)
            .sort((a, b) => b.purchases - a.purchases || String(b.last).localeCompare(String(a.last)) || a.supplier.localeCompare(b.supplier))[0] ?? null;
        const typical = (best ?? rows.slice().sort((a, b) => b.purchases - a.purchases)[0])?.median;
        let suggested = 0, source = 'none';
        if (s.order !== null) { suggested = s.order; source = 'level'; }
        else if (typical !== undefined && typical !== null && Number(typical) > 0) {
            suggested = WHOLE_UNITS.includes(s.unit) ? Math.ceil(Number(typical)) : Number(Number(typical).toFixed(3));
            source = 'history';
        }
        return {
            ...s,
            suggested,
            source,
            supplier: best ? { id: best.supplier_id, name: best.supplier, purchases: best.purchases, last: best.last ?? null } : null,
        };
    });
}

/** Purchase history for `withSupplier`: one row per (product, supplier). */
async function purchaseHistory(pool, ids) {
    if (ids.length === 0) return [];
    const { rows } = await pool.query(
        `SELECT g.product_id, g.supplier_id, sp.name AS supplier, count(*)::int AS purchases,
                to_char(max(g.date), 'YYYY-MM-DD') AS last,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY g.qty)::float8 AS median
           FROM (SELECT pa.product_id, c.supplier_id, c.date, c.folio, sum(c.quantity) AS qty
                   FROM product_aliases pa
                   JOIN purchases c ON c.description_norm = pa.alias_norm AND c.type = 'purchase' AND c.quantity > 0
                  WHERE pa.product_id = ANY($1::int[])
                  GROUP BY pa.product_id, c.supplier_id, c.date, c.folio) g
           LEFT JOIN suppliers sp ON sp.id = g.supplier_id
          GROUP BY g.product_id, g.supplier_id, sp.name`, [ids]);
    return rows;
}

module.exports = { suggestOrder, requisition, withSupplier, purchaseHistory, REORDER_MARGIN };
