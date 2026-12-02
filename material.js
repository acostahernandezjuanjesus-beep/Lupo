// ============================================================
//  material.js — Sales Material module (Sales and Admin)
//
//  Traceability for material arriving for Sales:
//   - which purchase order, supplier, work order, and owner it belongs to;
//   - idle days (from `last_used_at`) to spot unused stock;
//   - peer transfer requests between sales team members when someone
//     needs idle or shareable material.
//
//  Mounted behind `withSession` and `withRole('sales', 'admin')`:
//  storekeepers, operators, and technicians get 403 before touching the DB.
// ============================================================

const express = require('express');
const { toPositiveInt, toNumber, escapeLike, safeRollback, fail, Rejection } = require('./util');

const MATERIAL_STATUSES = ['available', 'in_use', 'depleted', 'transferred'];
const MAX_QUANTITY = 1_000_000;
const MAX_TEXT = 200;
const MAX_NOTES = 500;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function optionalText(value, { field, max = MAX_TEXT } = {}) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new Rejection(`${field} must be text`);
    const clean = value.trim();
    if (!clean) return null;
    if (clean.length > max) throw new Rejection(`${field} cannot exceed ${max} characters`);
    return clean;
}

function positiveQuantity(value, field = 'Quantity') {
    const n = toNumber(value);
    if (n === null || n <= 0 || n > MAX_QUANTITY) throw new Rejection(`${field} must be greater than zero`);
    if (Math.round(n * 1000) / 1000 !== n) throw new Rejection(`${field} accepts up to three decimals`);
    return n;
}

function nonNegativeQuantity(value, field = 'Available quantity') {
    const n = toNumber(value);
    if (n === null || n < 0 || n > MAX_QUANTITY) throw new Rejection(`${field} must be zero or greater`);
    if (Math.round(n * 1000) / 1000 !== n) throw new Rejection(`${field} accepts up to three decimals`);
    return n;
}

function readNewMaterial(body, userId) {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const description = optionalText(b.description, { field: 'Description', max: 300 });
    if (!description) throw new Rejection('Description is required');

    const initial_quantity = positiveQuantity(b.initial_quantity ?? b.quantity, 'Quantity');
    const unit = optionalText(b.unit, { field: 'Unit', max: 40 }) ?? 'piece';
    const purchase_order = optionalText(b.purchase_order, { field: 'Purchase order', max: 80 });
    const work_order = optionalText(b.work_order, { field: 'Work order', max: 80 });
    const supplier_text = optionalText(b.supplier_text, { field: 'Supplier', max: 160 });
    const location = optionalText(b.location, { field: 'Location', max: 120 });
    const notes = optionalText(b.notes, { field: 'Notes', max: MAX_NOTES });

    let supplier_id = null;
    if (b.supplier_id !== undefined && b.supplier_id !== null && b.supplier_id !== '') {
        supplier_id = toPositiveInt(b.supplier_id);
        if (supplier_id === null) throw new Rejection('Invalid supplier_id');
    }

    let product_id = null;
    if (b.product_id !== undefined && b.product_id !== null && b.product_id !== '') {
        product_id = toPositiveInt(b.product_id);
        if (product_id === null) throw new Rejection('Invalid product_id');
    }

    let owner_id = userId;
    if (b.owner_id !== undefined && b.owner_id !== null && b.owner_id !== '') {
        owner_id = toPositiveInt(b.owner_id);
        if (owner_id === null) throw new Rejection('Invalid owner_id');
    }

    let arrival_date = null;
    if (b.arrival_date !== undefined && b.arrival_date !== null && b.arrival_date !== '') {
        if (typeof b.arrival_date !== 'string' || !ISO_DATE.test(b.arrival_date.trim())) {
            throw new Rejection('Arrival date must use YYYY-MM-DD format');
        }
        arrival_date = b.arrival_date.trim();
    }

    const shareable = Boolean(b.shareable);

    return {
        description, product_id, initial_quantity, unit,
        purchase_order, supplier_id, supplier_text, work_order,
        location, owner_id, arrival_date, shareable, notes,
    };
}

const SELECT_MATERIAL = `
    SELECT m.id, m.description, m.product_id,
           m.initial_quantity::text AS initial_quantity,
           m.available_quantity::text AS available_quantity,
           m.unit, m.purchase_order,
           m.supplier_id, COALESCE(sp.name, m.supplier_text) AS supplier,
           m.supplier_text, m.work_order, m.location,
           m.owner_id, u.name AS owner,
           to_char(m.arrival_date, 'YYYY-MM-DD') AS arrival_date,
           m.last_used_at,
           GREATEST(0, floor(extract(epoch FROM (now() - m.last_used_at)) / 86400))::int AS idle_days,
           m.status, m.shareable, m.notes,
           m.created_by, c.name AS created_by_name, m.created_at,
           (SELECT count(*)::int FROM sales_material_requests s
             WHERE s.material_id = m.id AND s.status = 'pending') AS pending_requests
      FROM sales_materials m
      JOIN users u ON u.id = m.owner_id
      JOIN users c ON c.id = m.created_by
      LEFT JOIN suppliers sp ON sp.id = m.supplier_id`;

module.exports = function createMaterialRoutes(pool) {
    const router = express.Router();

    // List + filters + owners catalog + quick summary.
    router.get('/', async (req, res) => {
        const conditions = [];
        const values = [];

        const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
        if (q) {
            values.push(`%${escapeLike(q)}%`);
            const n = values.length;
            conditions.push(
                `(m.description ILIKE $${n} ESCAPE '\\' OR COALESCE(m.purchase_order, '') ILIKE $${n} ESCAPE '\\'`
                + ` OR COALESCE(m.work_order, '') ILIKE $${n} ESCAPE '\\'`
                + ` OR COALESCE(sp.name, m.supplier_text, '') ILIKE $${n} ESCAPE '\\'`
                + ` OR u.name ILIKE $${n} ESCAPE '\\')`
            );
        }

        if (req.query.owner_id) {
            const ownerId = toPositiveInt(req.query.owner_id);
            if (ownerId === null) return res.status(400).json({ error: 'Invalid owner_id' });
            values.push(ownerId);
            conditions.push(`m.owner_id = $${values.length}`);
        }

        if (req.query.status) {
            if (!MATERIAL_STATUSES.includes(req.query.status)) {
                return res.status(400).json({ error: 'Invalid status' });
            }
            values.push(req.query.status);
            conditions.push(`m.status = $${values.length}`);
        }

        if (req.query.wo && typeof req.query.wo === 'string' && req.query.wo.trim()) {
            values.push(`%${escapeLike(req.query.wo.trim())}%`);
            conditions.push(`COALESCE(m.work_order, '') ILIKE $${values.length} ESCAPE '\\'`);
        }

        if (req.query.po && typeof req.query.po === 'string' && req.query.po.trim()) {
            values.push(`%${escapeLike(req.query.po.trim())}%`);
            conditions.push(`COALESCE(m.purchase_order, '') ILIKE $${values.length} ESCAPE '\\'`);
        }

        if (req.query.idle_days) {
            const days = toPositiveInt(req.query.idle_days);
            if (days === null) return res.status(400).json({ error: 'idle_days must be a positive integer' });
            values.push(days);
            conditions.push(`m.status IN ('available', 'in_use') AND m.available_quantity > 0 AND m.last_used_at <= now() - ($${values.length} || ' days')::interval`);
        }

        if (req.query.shareable === '1' || req.query.shareable === 'true') {
            conditions.push(`m.status IN ('available', 'in_use') AND m.available_quantity > 0 AND (m.shareable OR m.last_used_at <= now() - interval '30 days')`);
        }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        try {
            const [list, owners, summaryQ] = await Promise.all([
                pool.query(
                    `${SELECT_MATERIAL} ${where}
                      ORDER BY (m.status IN ('available', 'in_use')) DESC, m.last_used_at ASC, m.id DESC
                      LIMIT 500`,
                    values
                ),
                pool.query(
                    `SELECT id, name, role FROM users
                      WHERE active AND role IN ('sales', 'admin')
                      ORDER BY name`
                ),
                pool.query(
                    `SELECT
                        count(*)::int AS total,
                        count(*) FILTER (WHERE status IN ('available', 'in_use') AND available_quantity > 0)::int AS active,
                        count(*) FILTER (WHERE status IN ('available', 'in_use') AND available_quantity > 0
                                           AND last_used_at <= now() - interval '30 days')::int AS idle_30,
                        count(*) FILTER (WHERE status IN ('available', 'in_use') AND available_quantity > 0
                                           AND last_used_at <= now() - interval '60 days')::int AS idle_60,
                        count(*) FILTER (WHERE status IN ('available', 'in_use') AND available_quantity > 0
                                           AND (shareable OR last_used_at <= now() - interval '30 days'))::int AS shareable,
                        (SELECT count(*)::int FROM sales_material_requests
                          WHERE status = 'pending' AND owner_id = $1) AS requests_for_me
                       FROM sales_materials`,
                    [req.user.id]
                ),
            ]);

            res.json({
                materials: list.rows,
                owners: owners.rows,
                summary: summaryQ.rows[0] ?? {
                    total: 0, active: 0, idle_30: 0, idle_60: 0, shareable: 0, requests_for_me: 0,
                },
            });
        } catch (err) {
            fail(req, res, err, 'Could not load sales materials');
        }
    });

    // Register sales material.
    router.post('/', async (req, res) => {
        let data;
        try {
            data = readNewMaterial(req.body, req.user.id);
        } catch (e) {
            if (e instanceof Rejection) return res.status(e.status).json({ error: e.message });
            throw e;
        }

        try {
            const { rows: [owner] } = await pool.query(
                `SELECT id FROM users WHERE id = $1 AND active AND role IN ('sales', 'admin')`,
                [data.owner_id]
            );
            if (!owner) return res.status(400).json({ error: 'Owner must be an active Sales or Admin user' });

            if (data.supplier_id !== null) {
                const { rows: [sp] } = await pool.query('SELECT id FROM suppliers WHERE id = $1', [data.supplier_id]);
                if (!sp) return res.status(404).json({ error: 'Selected supplier does not exist' });
            }

            const { rows: [{ id }] } = await pool.query(
                `INSERT INTO sales_materials
                    (description, product_id, initial_quantity, available_quantity, unit,
                     purchase_order, supplier_id, supplier_text, work_order, location,
                     owner_id, arrival_date, shareable, notes, created_by)
                 VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::date, CURRENT_DATE), $12, $13, $14)
                 RETURNING id`,
                [
                    data.description, data.product_id, data.initial_quantity, data.unit,
                    data.purchase_order, data.supplier_id, data.supplier_text, data.work_order,
                    data.location, data.owner_id, data.arrival_date,
                    data.shareable, data.notes, req.user.id,
                ]
            );

            const { rows: [created] } = await pool.query(`${SELECT_MATERIAL} WHERE m.id = $1`, [id]);
            res.status(201).json(created);
        } catch (err) {
            fail(req, res, err, 'Could not register material');
        }
    });

    // Update details, consumption, shareable flag, or mark as used.
    router.patch('/:id', async (req, res) => {
        const id = toPositiveInt(req.params.id);
        if (id === null) return res.status(400).json({ error: 'Invalid id' });
        const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

        try {
            const { rows: [current] } = await pool.query('SELECT * FROM sales_materials WHERE id = $1', [id]);
            if (!current) return res.status(404).json({ error: 'Material not found' });

            const canEdit = req.user.role === 'admin'
                || current.owner_id === req.user.id
                || current.created_by === req.user.id;
            if (!canEdit) {
                return res.status(403).json({ error: 'Only the owner or an admin can edit this material; request it from your teammate if you need it' });
            }

            const sets = [];
            const values = [];
            const add = (col, val) => { values.push(val); sets.push(`${col} = $${values.length}`); };

            let touchedUse = Boolean(b.mark_used);

            if (b.description !== undefined) {
                const d = optionalText(b.description, { field: 'Description', max: 300 });
                if (!d) throw new Rejection('Description cannot be empty');
                add('description', d);
            }
            if (b.unit !== undefined) {
                const u = optionalText(b.unit, { field: 'Unit', max: 40 });
                if (!u) throw new Rejection('Unit cannot be empty');
                add('unit', u);
            }
            if (b.purchase_order !== undefined) add('purchase_order', optionalText(b.purchase_order, { field: 'Purchase order', max: 80 }));
            if (b.work_order !== undefined) add('work_order', optionalText(b.work_order, { field: 'Work order', max: 80 }));
            if (b.location !== undefined) add('location', optionalText(b.location, { field: 'Location', max: 120 }));
            if (b.supplier_text !== undefined) add('supplier_text', optionalText(b.supplier_text, { field: 'Supplier', max: 160 }));
            if (b.notes !== undefined) add('notes', optionalText(b.notes, { field: 'Notes', max: MAX_NOTES }));
            if (b.shareable !== undefined) add('shareable', Boolean(b.shareable));

            if (b.supplier_id !== undefined) {
                if (b.supplier_id === null || b.supplier_id === '') {
                    add('supplier_id', null);
                } else {
                    const pid = toPositiveInt(b.supplier_id);
                    if (pid === null) throw new Rejection('Invalid supplier_id');
                    add('supplier_id', pid);
                }
            }

            if (b.owner_id !== undefined) {
                const ownerId = toPositiveInt(b.owner_id);
                if (ownerId === null) throw new Rejection('Invalid owner_id');
                const { rows: [owner] } = await pool.query(
                    `SELECT id FROM users WHERE id = $1 AND active AND role IN ('sales', 'admin')`,
                    [ownerId]
                );
                if (!owner) throw new Rejection('Owner must be an active Sales or Admin user');
                add('owner_id', ownerId);
            }

            let newQuantity = null;
            if (b.available_quantity !== undefined) {
                newQuantity = nonNegativeQuantity(b.available_quantity);
                add('available_quantity', newQuantity);
                touchedUse = true;
            }

            if (b.status !== undefined) {
                if (!MATERIAL_STATUSES.includes(b.status)) throw new Rejection('Invalid status');
                add('status', b.status);
            } else if (newQuantity === 0) {
                add('status', 'depleted');
            }

            if (touchedUse) sets.push('last_used_at = now()');
            if (sets.length === 0) return res.status(400).json({ error: 'No changes sent' });
            sets.push('updated_at = now()');

            values.push(id);
            await pool.query(`UPDATE sales_materials SET ${sets.join(', ')} WHERE id = $${values.length}`, values);
            const { rows: [updated] } = await pool.query(`${SELECT_MATERIAL} WHERE m.id = $1`, [id]);
            res.json(updated);
        } catch (err) {
            if (err instanceof Rejection) return res.status(err.status).json({ error: err.message });
            fail(req, res, err, 'Could not update material');
        }
    });

    // Peer transfer requests between sales team members.
    router.get('/requests', async (req, res) => {
        try {
            const isAdmin = req.user.role === 'admin';
            const { rows } = await pool.query(
                `SELECT s.id, s.material_id, m.description AS material_description, m.unit,
                        m.purchase_order, m.work_order AS source_work_order,
                        COALESCE(sp.name, m.supplier_text) AS supplier,
                        m.available_quantity::text AS current_available_quantity,
                        s.requester_id, u_req.name AS requester,
                        s.owner_id, u_own.name AS owner,
                        s.requested_quantity::text AS requested_quantity,
                        s.target_work_order, s.message, s.status,
                        s.resolved_by, u_res.name AS resolved_by_name,
                        s.created_at, s.resolved_at
                   FROM sales_material_requests s
                   JOIN sales_materials m ON m.id = s.material_id
                   LEFT JOIN suppliers sp ON sp.id = m.supplier_id
                   JOIN users u_req ON u_req.id = s.requester_id
                   JOIN users u_own ON u_own.id = s.owner_id
                   LEFT JOIN users u_res ON u_res.id = s.resolved_by
                  WHERE ($1::boolean OR s.owner_id = $2 OR s.requester_id = $2)
                  ORDER BY (s.status = 'pending') DESC, s.created_at DESC
                  LIMIT 200`,
                [isAdmin, req.user.id]
            );
            res.json({ requests: rows });
        } catch (err) {
            fail(req, res, err, 'Could not load transfer requests');
        }
    });

    // Request material from a teammate.
    router.post('/:id/request', async (req, res) => {
        const materialId = toPositiveInt(req.params.id);
        if (materialId === null) return res.status(400).json({ error: 'Invalid id' });
        const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

        let requested_quantity, target_work_order, message;
        try {
            requested_quantity = positiveQuantity(b.requested_quantity ?? b.quantity, 'Requested quantity');
            target_work_order = optionalText(b.target_work_order, { field: 'Target work order', max: 80 });
            message = optionalText(b.message, { field: 'Message', max: 300 });
        } catch (e) {
            if (e instanceof Rejection) return res.status(e.status).json({ error: e.message });
            throw e;
        }

        try {
            const { rows: [m] } = await pool.query('SELECT * FROM sales_materials WHERE id = $1', [materialId]);
            if (!m) return res.status(404).json({ error: 'Material not found' });
            if (m.owner_id === req.user.id) {
                return res.status(400).json({ error: 'You already own this material' });
            }
            if (!['available', 'in_use'].includes(m.status) || Number(m.available_quantity) <= 0) {
                return res.status(409).json({ error: 'This material has no available quantity left' });
            }
            if (requested_quantity > Number(m.available_quantity)) {
                return res.status(409).json({ error: `Only ${m.available_quantity} ${m.unit} available` });
            }

            const { rows: [{ id }] } = await pool.query(
                `INSERT INTO sales_material_requests
                    (material_id, requester_id, owner_id, requested_quantity, target_work_order, message)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING id`,
                [materialId, req.user.id, m.owner_id, requested_quantity, target_work_order, message]
            );
            res.status(201).json({ id });
        } catch (err) {
            fail(req, res, err, 'Could not send request to teammate');
        }
    });

    // Approve, reject, or cancel a transfer request.
    router.patch('/requests/:id', async (req, res) => {
        const reqId = toPositiveInt(req.params.id);
        if (reqId === null) return res.status(400).json({ error: 'Invalid id' });
        const status = req.body?.status;
        if (!['approved', 'rejected', 'cancelled'].includes(status)) {
            return res.status(400).json({ error: 'status must be approved, rejected, or cancelled' });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { rows: [sol] } = await client.query(
                'SELECT * FROM sales_material_requests WHERE id = $1 FOR UPDATE',
                [reqId]
            );
            if (!sol) { await safeRollback(client); return res.status(404).json({ error: 'Request not found' }); }
            if (sol.status !== 'pending') {
                await safeRollback(client);
                return res.status(409).json({ error: `Request is already ${sol.status}` });
            }

            const isAdmin = req.user.role === 'admin';
            if (status === 'cancelled') {
                if (sol.requester_id !== req.user.id && !isAdmin) {
                    await safeRollback(client);
                    return res.status(403).json({ error: 'Only the requester can cancel this request' });
                }
            } else if (sol.owner_id !== req.user.id && !isAdmin) {
                await safeRollback(client);
                return res.status(403).json({ error: 'Only the material owner or an admin can respond to this request' });
            }

            let newMaterialId = null;
            if (status === 'approved') {
                const { rows: [m] } = await client.query(
                    `SELECT m.*, u.name AS owner_name
                       FROM sales_materials m
                       JOIN users u ON u.id = m.owner_id
                      WHERE m.id = $1 FOR UPDATE OF m`,
                    [sol.material_id]
                );
                if (!m || Number(m.available_quantity) < Number(sol.requested_quantity)) {
                    await safeRollback(client);
                    return res.status(409).json({ error: 'Not enough available quantity left to approve the transfer' });
                }

                const remaining = Math.round((Number(m.available_quantity) - Number(sol.requested_quantity)) * 1000) / 1000;
                const nextStatus = remaining === 0 ? 'transferred' : m.status;
                await client.query(
                    `UPDATE sales_materials
                        SET available_quantity = $1, status = $2, last_used_at = now(), updated_at = now()
                      WHERE id = $3`,
                    [remaining, nextStatus, m.id]
                );

                const transferNote = `Transferred from ${m.owner_name}`
                    + (m.work_order ? ` (source WO: ${m.work_order})` : '')
                    + (sol.message ? ` · ${sol.message}` : '');

                const { rows: [{ id: createdId }] } = await client.query(
                    `INSERT INTO sales_materials
                        (description, product_id, initial_quantity, available_quantity, unit,
                         purchase_order, supplier_id, supplier_text, work_order, location,
                         owner_id, arrival_date, shareable, notes, created_by)
                     VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, false, $12, $13)
                     RETURNING id`,
                    [
                        m.description, m.product_id, sol.requested_quantity, m.unit,
                        m.purchase_order, m.supplier_id, m.supplier_text,
                        sol.target_work_order || m.work_order,
                        m.location, sol.requester_id, m.arrival_date, transferNote, req.user.id,
                    ]
                );
                newMaterialId = createdId;
            }

            await client.query(
                `UPDATE sales_material_requests
                    SET status = $1, resolved_by = $2, resolved_at = now()
                  WHERE id = $3`,
                [status, req.user.id, reqId]
            );
            await client.query('COMMIT');
            res.json({ id: reqId, status, new_material_id: newMaterialId });
        } catch (err) {
            await safeRollback(client);
            fail(req, res, err, 'Could not update transfer request');
        } finally {
            client.release();
        }
    });

    return router;
};
