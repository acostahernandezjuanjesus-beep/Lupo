// ============================================================
//  discards.js — Bring-to-catalog discard decisions and supplier lookup for suggestions
//
//  Discards live in `purchase_discards`:
//   - product_id NULL: the description is not brought into the catalog;
//   - product_id N:    "not that product" — that suggestion is not proposed again.
//  Neither touches purchases or the catalog: they only hide decided items and can be undone.
// ============================================================

/**
 * Discards for a set of normalized descriptions.
 * Returns Map(description_norm -> { all: boolean, products: [{ id, code, name }] }).
 */
async function discardsOf(queryable, norms) {
    const map = new Map();
    if (norms.length === 0) return map;
    const { rows } = await queryable.query(
        `SELECT d.description_norm, d.product_id, p.code, p.name
           FROM purchase_discards d
           LEFT JOIN products p ON p.id = d.product_id
          WHERE d.description_norm = ANY($1::text[])
          ORDER BY d.id`, [norms]);
    for (const r of rows) {
        if (!map.has(r.description_norm)) map.set(r.description_norm, { all: false, products: [] });
        const d = map.get(r.description_norm);
        if (r.product_id === null) d.all = true;
        else d.products.push({ id: r.product_id, code: r.code, name: r.name });
    }
    return map;
}

/**
 * Who each product is bought from according to the books: up to `limit` suppliers per product,
 * most frequent first (distinct purchases = one folio on one day; ties broken by most recent).
 * Returns Map(product_id -> [{ name, purchases }]).
 */
async function suppliersOfProducts(queryable, ids, limit = 3) {
    const map = new Map();
    if (ids.length === 0) return map;
    const { rows } = await queryable.query(
        `SELECT g.product_id, g.name, count(*)::int AS purchases, max(g.date) AS last_date
           FROM (SELECT pa.product_id, COALESCE(sp.name, c.supplier_text) AS name, c.date, c.folio
                   FROM product_aliases pa
                   JOIN purchases c ON c.description_norm = pa.alias_norm AND c.type = 'purchase'
                   LEFT JOIN suppliers sp ON sp.id = c.supplier_id
                  WHERE pa.product_id = ANY($1::int[])
                    AND COALESCE(sp.name, c.supplier_text) IS NOT NULL
                  GROUP BY pa.product_id, COALESCE(sp.name, c.supplier_text), c.date, c.folio) g
          GROUP BY g.product_id, g.name
          ORDER BY g.product_id, count(*) DESC, max(g.date) DESC NULLS LAST, g.name`, [ids]);
    for (const r of rows) {
        const list = map.get(r.product_id) ?? [];
        if (list.length < limit) list.push({ name: r.name, purchases: r.purchases });
        map.set(r.product_id, list);
    }
    return map;
}

/**
 * Attaches each unlinked group's suggestion (excluding rejected products) and who that
 * suggested product is bought from. Linked groups carry no suggestion.
 */
async function withSuggestions(queryable, groups, candidates, discards, suggest) {
    const attached = groups.map(g => {
        const d = discards.get(g.description_norm) ?? null;
        if (g.product) return { ...g, suggestion: null, discards: d };
        const rejected = new Set((d?.products ?? []).map(p => p.id));
        const s = suggest(g.description_norm, rejected.size ? candidates.filter(c => !rejected.has(c.product.id)) : candidates);
        return { ...g, discards: d, suggestion: s };
    });
    const ids = [...new Set(attached.filter(g => g.suggestion).map(g => g.suggestion.product.id))];
    const suppliers = await suppliersOfProducts(queryable, ids);
    return attached.map(g => g.suggestion ? { ...g, suggestion: { ...g.suggestion, suppliers: suppliers.get(g.suggestion.product.id) ?? [] } } : g);
}

module.exports = { discardsOf, suppliersOfProducts, withSuggestions };
