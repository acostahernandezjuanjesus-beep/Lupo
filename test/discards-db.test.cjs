const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../index');
const { skip, createDb } = require('../scripts/testDb.cjs');

let db_, pool, server, base, book, rowNum = 0;
before(async () => {
    if (skip) return;
    db_ = await createDb('discards');
    pool = db_.pool;
    const [{ id: u }] = await q(`INSERT INTO users (name, username, role) VALUES ('Storekeeper', 'sk', 'storekeeper') RETURNING id`);
    [{ id: book }] = await q(`INSERT INTO purchase_books (file, period) VALUES ('book.xlsx', '2026-08') RETURNING id`);
    const identity = {
        requireSession: () => (req, _res, next) => { req.user = { id: u, role: 'storekeeper' }; next(); },
        requireRole: (...roles) => (req, res, next) => roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'no' }),
    };
    server = createApp(pool, identity).listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
}, { timeout: 120_000 });
after(async () => { if (!skip) { if (server) await new Promise(r => server.close(r)); if (db_) await db_.close(); } });

const q = (sql, a) => pool.query(sql, a).then(r => r.rows);
const api = async (route, method = 'GET', body) => {
    const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
};

async function purchase(description, supplier, date, folio, quantity = 1) {
    const [{ id: sid }] = await q(`INSERT INTO suppliers (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id`, [supplier])
        .then(async r => r.length ? r : q('SELECT id FROM suppliers WHERE name = $1', [supplier]));
    await q(`INSERT INTO purchases (book_id, sheet, sheet_order, cell, row_num, type, date_status, description, quantity, unit_price, supplier_text, supplier_id, date, folio)
             VALUES ($1, 'S', 1, 'A1', $2, 'purchase', 'explicit date', $3, $4, 10, $5, $6, $7, $8)`, [book, ++rowNum, description, quantity, supplier, sid, date, folio]);
}

test('search, suggested supplier, reject suggestion, discard, and restore', { skip }, async () => {
    const [{ id: disc }] = await q(`INSERT INTO products (code, name, unit, quantity) VALUES ('ABR-DISC-D', 'Cutting disc 4 1/2', 'piece', 0) RETURNING id`);
    await q(`INSERT INTO product_aliases (product_id, alias, origin) VALUES ($1, 'CUTTING DISC 4 1/2', 'manual')`, [disc]);
    for (const [i, f] of ['2026-08-03', '2026-08-10', '2026-08-17'].entries()) await purchase('CUTTING DISC 4 1/2', 'SSM', f, 'S' + i);
    await purchase('CUTTING DISC 4 1/2', 'EQUIMM', '2026-08-20', 'E1');
    await purchase('CUTTING DISC 4 1/2"', 'SSM', '2026-08-25', 'N1');
    await purchase('FREIGHT TO DALLAS', 'CARRIER', '2026-08-26', 'T1');
    const list = async (extra = '') => (await api('/api/purchases/recurring?only_recurring=false' + extra)).body;
    const names = l => l.groups.map(g => g.description);

    // Unlinked: both appear, and the suggestion lists who the product is bought from (most frequent first).
    const initial = await list();
    assert.deepEqual(names(initial).sort(), ['CUTTING DISC 4 1/2"', 'FREIGHT TO DALLAS']);
    const dGroup = initial.groups.find(g => g.description.endsWith('"'));
    assert.equal(dGroup.suggestion.product.id, disc);
    assert.deepEqual(dGroup.suggestion.suppliers, [{ name: 'SSM', purchases: 3 }, { name: 'EQUIMM', purchases: 1 }]);

    // Search by name: words in any order, case-insensitive; % is literal, not wildcard.
    assert.deepEqual(names(await list('&q=' + encodeURIComponent('dallas freight'))), ['FREIGHT TO DALLAS']);
    assert.deepEqual(names(await list('&q=disc')), ['CUTTING DISC 4 1/2"']);
    assert.equal((await list('&q=' + encodeURIComponent('%'))).total, 0);

    // Reject a specific suggestion: suggestion disappears, description remains unlinked.
    assert.equal((await api('/api/purchases/discards', 'POST', { description: 'CUTTING DISC 4 1/2"', product_id: disc })).status, 201);
    assert.equal((await api('/api/purchases/discards', 'POST', { description: 'CUTTING DISC 4 1/2"', product_id: disc })).status, 201);
    assert.equal((await q('SELECT count(*)::int AS n FROM purchase_discards'))[0].n, 1);
    const afterReject = await list();
    assert.equal(afterReject.groups.find(g => g.description.endsWith('"')).suggestion, null);
    assert.equal((await list('&status=with_suggestion')).total, 0);

    // Discard the freight description: leaves Unlinked and shows up in Discarded alongside the rejected one.
    assert.equal((await api('/api/purchases/discards', 'POST', { description: 'freight to dallas' })).status, 201);
    assert.deepEqual(names(await list()), ['CUTTING DISC 4 1/2"']);
    const discarded = await list('&status=discarded');
    assert.deepEqual(names(discarded).sort(), ['CUTTING DISC 4 1/2"', 'FREIGHT TO DALLAS']);
    assert.equal(discarded.groups.find(g => g.description === 'FREIGHT TO DALLAS').discards.all, true);
    assert.equal((await list('&status=all')).total, 3, 'discarding does not delete: All still shows it');

    // Restore clears all discards for that description: suggestion comes back.
    assert.equal((await api('/api/purchases/discards?description=' + encodeURIComponent('CUTTING DISC 4 1/2"'), 'DELETE')).status, 204);
    assert.equal((await api('/api/purchases/discards?description=' + encodeURIComponent('FREIGHT TO DALLAS'), 'DELETE')).status, 204);
    const finalList = await list();
    assert.equal(finalList.total, 2);
    assert.equal(finalList.groups.find(g => g.description.endsWith('"')).suggestion.product.id, disc);
    assert.equal((await q('SELECT count(*)::int AS n FROM purchases'))[0].n, 6, 'no purchase was touched');

    // Rejecting a product that gets deleted cascades away cleanly.
    await api('/api/purchases/discards', 'POST', { description: 'CUTTING DISC 4 1/2"', product_id: disc });
    await q('DELETE FROM product_aliases WHERE product_id = $1', [disc]);
    await q('DELETE FROM products WHERE id = $1', [disc]);
    assert.equal((await q('SELECT count(*)::int AS n FROM purchase_discards'))[0].n, 0);
});
