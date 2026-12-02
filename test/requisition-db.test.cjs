const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { withSupplier, purchaseHistory } = require('../requisition');
const { skip, createDb } = require('../scripts/testDb.cjs');

let db_, pool;
before(async () => { if (!skip) { db_ = await createDb('requisition'); pool = db_.pool; } }, { timeout: 120_000 });
after(async () => { if (!skip) await db_.close(); });
const q = (sql, a) => pool.query(sql, a).then(r => r.rows);

test('requisition supplier is the one bought from most often (one folio per day = one purchase) with typical quantity', { skip }, async () => {
    const [{ id: book }] = await q(`INSERT INTO purchase_books (file, period) VALUES ('p.xlsx', '2026-08') RETURNING id`);
    const [{ id: prod }] = await q(`INSERT INTO products (code, name, unit, quantity) VALUES ('REQ-DISC', 'Disc', 'piece', 5) RETURNING id`);
    await q(`INSERT INTO product_aliases (product_id, alias, origin) VALUES ($1, 'DISC REQ', 'manual')`, [prod]);
    const [{ id: a }] = await q(`INSERT INTO suppliers (name) VALUES ('FREQUENT') RETURNING id`);
    const [{ id: b }] = await q(`INSERT INTO suppliers (name) VALUES ('ONCE EXPENSIVE') RETURNING id`);
    let row = 0;
    const purchase = (sid, date, folio, quantity) => q(
        `INSERT INTO purchases (book_id, sheet, sheet_order, cell, row_num, type, date_status, description, quantity, unit_price, supplier_text, supplier_id, date, folio)
         VALUES ($1, 'S', 1, 'A1', $2, 'purchase', 'explicit date', 'DISC REQ', $3, 10, 'x', $4, $5, $6)`, [book, ++row, quantity, sid, date, folio]);
    for (const [i, qty] of [10, 20, 30].entries()) await purchase(a, `2026-08-0${i + 1}`, 'F' + i, qty);
    await purchase(a, '2026-08-03', 'F2', 5);                 // same folio & day: still ONE purchase (35)
    await purchase(b, '2026-08-09', 'G1', 1000);

    const hist = await purchaseHistory(pool, [prod]);
    const [r] = withSupplier([{ id: prod, code: 'REQ-DISC', name: 'Disc', unit: 'piece', status: 'order_now', order: null }], hist);
    assert.equal(r.supplier.name, 'FREQUENT'); assert.equal(r.supplier.purchases, 3);
    assert.equal(r.suggested, 20, 'median of 10, 20, and 35 per purchase');
    assert.equal(r.source, 'history');
    assert.deepEqual(await purchaseHistory(pool, []), []);
});
