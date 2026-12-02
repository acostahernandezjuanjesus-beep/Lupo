const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../index');
const auth = require('../auth');

async function setup(t, role, userId = 7) {
    const queries = [];
    let currentMaterial = {
        id: 10,
        description: 'Steel plate 1/4 in',
        product_id: null,
        initial_quantity: '5.000',
        available_quantity: '5.000',
        unit: 'piece',
        purchase_order: 'PO-2026-100',
        supplier_id: 1,
        supplier: 'North Steel',
        supplier_text: null,
        work_order: 'WO-500',
        location: 'Rack B',
        owner_id: 20,
        owner: 'Sales Rep 1',
        owner_name: 'Sales Rep 1',
        arrival_date: '2026-09-01',
        last_used_at: '2026-09-01T12:00:00Z',
        idle_days: 90,
        status: 'available',
        shareable: false,
        notes: null,
        created_by: 20,
        created_by_name: 'Sales Rep 1',
        created_at: '2026-09-01T12:00:00Z',
        pending_requests: 0,
    };

    const pool = {
        async query(sql, args = []) {
            queries.push({ sql, args });
            if (/FROM sessions s/.test(sql)) {
                return { rows: [{ id: userId, name: 'Test User', role, must_change_password: false }] };
            }
            if (/FROM users\s+WHERE active AND role IN \('sales', 'admin'\)/.test(sql)) {
                return { rows: [{ id: 20, name: 'Sales Rep 1', role: 'sales' }, { id: 7, name: 'Sales Rep 2', role: 'sales' }] };
            }
            if (/SELECT id FROM users WHERE id = \$1 AND active AND role IN \('sales', 'admin'\)/.test(sql)) {
                return { rows: [{ id: args[0] }] };
            }
            if (/SELECT id FROM suppliers WHERE id = \$1/.test(sql)) {
                return { rows: [{ id: args[0] }] };
            }
            if (/FROM sales_materials\s*$/.test(sql.trim()) || /SELECT\s+count\(\*\)::int AS total/.test(sql)) {
                return { rows: [{ total: 1, active: 1, idle_30: 1, idle_60: 1, shareable: 1, requests_for_me: 0 }] };
            }
            if (/INSERT INTO sales_material_requests/.test(sql)) {
                return { rows: [{ id: 55 }] };
            }
            if (/INSERT INTO sales_materials\b/.test(sql)) {
                return { rows: [{ id: 11 }] };
            }
            if (/SELECT \* FROM sales_materials WHERE id = \$1/.test(sql)) {
                return { rows: [currentMaterial] };
            }
            if (/FROM sales_materials m/.test(sql)) {
                return { rows: [currentMaterial] };
            }
            if (/FROM sales_material_requests s/.test(sql)) {
                return { rows: [] };
            }
            if (/SELECT \* FROM sales_material_requests WHERE id = \$1 FOR UPDATE/.test(sql)) {
                return {
                    rows: [{
                        id: 55,
                        material_id: 10,
                        requester_id: 7,
                        owner_id: 20,
                        requested_quantity: '2.000',
                        target_work_order: 'WO-900',
                        message: 'Need it urgently',
                        status: 'pending',
                    }],
                };
            }
            if (/purchase_books/.test(sql)) {
                return { rows: [] };
            }
            return { rows: [] };
        },
        async connect() { return { query: this.query.bind(this), release() {} }; },
    };

    const identity = {
        requireSession: () => (req, res, next) => { req.user = { id: userId, name: 'Test User', role }; next(); },
        requireRole: (...roles) => (req, res, next) =>
            roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Insufficient role' }),
    };

    const server = createApp(pool, identity).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, method = 'GET', body) => {
        const init = { method, headers: { Authorization: 'Bearer test-token' } };
        if (body !== undefined) {
            init.headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
        }
        const r = await fetch(url + path, init);
        const text = await r.text();
        return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    return { request, queries, setMaterial: m => { currentMaterial = m; } };
}

test('roles: auth.ROLES includes sales', () => {
    assert.ok(auth.ROLES.includes('sales'));
    assert.ok(auth.SALES_ROLES.includes('sales'));
    assert.ok(auth.SALES_ROLES.includes('admin'));
    assert.ok(!auth.SALES_ROLES.includes('storekeeper'));
    assert.ok(!auth.SALES_ROLES.includes('operator'));
});

test('material: storekeeper and operator get 403 on every route without touching the DB', async t => {
    for (const role of ['storekeeper', 'operator']) {
        const env = await setup(t, role);
        const routes = [
            ['GET', '/api/material'],
            ['POST', '/api/material', { description: 'Plate', initial_quantity: 2 }],
            ['PATCH', '/api/material/10', { available_quantity: 1 }],
            ['GET', '/api/material/requests'],
            ['POST', '/api/material/10/request', { requested_quantity: 1 }],
            ['PATCH', '/api/material/requests/55', { status: 'approved' }],
        ];
        for (const [method, path, body] of routes) {
            const r = await env.request(path, method, body);
            assert.equal(r.status, 403, `${role}: ${method} ${path}`);
        }
        assert.equal(env.queries.length, 0);
    }
});

test('material: sales and admin list, register, and request material from teammates', async t => {
    for (const role of ['sales', 'admin']) {
        const env = await setup(t, role, 7);
        const list = await env.request('/api/material');
        assert.equal(list.status, 200);
        assert.equal(list.body.materials.length, 1);
        assert.equal(list.body.materials[0].owner, 'Sales Rep 1');

        const created = await env.request('/api/material', 'POST', {
            description: 'Square tube 2x2',
            initial_quantity: 4,
            unit: 'length',
            purchase_order: 'PO-2026-200',
            supplier_text: 'Valley Steel',
            work_order: 'WO-710',
            owner_id: 7,
        });
        assert.equal(created.status, 201);

        const req = await env.request('/api/material/10/request', 'POST', {
            requested_quantity: 2,
            target_work_order: 'WO-900',
            message: 'Need it today',
        });
        assert.equal(req.status, 201);
        assert.equal(req.body.id, 55);
    }
});

test('material: owner approves transfer and splits material to requester', async t => {
    const env = await setup(t, 'sales', 20);
    const r = await env.request('/api/material/requests/55', 'PATCH', { status: 'approved' });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'approved');
    assert.equal(r.body.new_material_id, 11);
});

test('material: refuses requesting own material or exceeding available quantity', async t => {
    const own = await setup(t, 'sales', 20);
    const r1 = await own.request('/api/material/10/request', 'POST', { requested_quantity: 1 });
    assert.equal(r1.status, 400);

    const other = await setup(t, 'sales', 7);
    const r2 = await other.request('/api/material/10/request', 'POST', { requested_quantity: 10 });
    assert.equal(r2.status, 409);
});

test('sales: accesses purchases like storekeeper, but gets 403 on admin routes', async t => {
    const env = await setup(t, 'sales', 7);
    const books = await env.request('/api/purchases/books');
    assert.equal(books.status, 200);

    for (const path of ['/api/admin/users', '/api/admin/diagnostics', '/api/admin/audit-log', '/api/admin/backup']) {
        const r = await env.request(path);
        assert.equal(r.status, 403, `sales must not access ${path}`);
    }
});
